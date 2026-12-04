/** tests/Feature/ComposeDeployTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { DetectRepository } from '@/server/mcp/tools/Deploy/DetectRepository';
import { RepositoryDetector } from '@/server/support/ServiceTemplates/RepositoryDetector';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { TemplateGuide } from '@/server/support/ServiceTemplates/TemplateGuide';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, pestTest } from '@tests/harness';
import { commandRequests, fakeGateway, ownerOf } from './AppsDeploy.helpers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

async function composeMachine(daemon = '0.1.1-pre.38'): Promise<[Workspace, Machine, string]> {
    fakeGateway();

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ ip_address: '203.0.113.7' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: daemon }).save();

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}/deploy`];
}

function sentComposeJob(): Bag | null {
    const command = commandRequests()[0];
    return command === undefined ? null : JSON.parse(command.body()).command.job;
}

const COMPOSE_STACK = `services:
  web:
    build: .
    ports:
      - "127.0.0.1:\${APP_PORT:-8080}:3000"
    environment:
      DATABASE_URL: \${DATABASE_URL}
  db:
    image: postgres:17
    ports:
      - 5432:5432`;

test('a repository whose Compose file builds it runs as a stack, on the port it publishes', () => {
    const match = RepositoryDetector.make().match(['compose.yaml', 'Dockerfile', 'package.json'], {
        'compose.yaml': COMPOSE_STACK,
        'package.json': '{"dependencies":{"next":"15"}}',
    });

    expect(match).toMatchObject({ template: 'compose-file', framework: 'Docker Compose', composeFile: 'compose.yaml', composePort: 8080 });
});

test('a Compose file that only starts a database leaves the framework in charge, and says it’s there', () => {
    const dev = 'services:\n  db:\n    image: postgres:17\n    ports:\n      - 5432:5432\n';
    const match = RepositoryDetector.make().match(['docker-compose.yml', 'package.json'], {
        'docker-compose.yml': dev,
        'package.json': '{"dependencies":{"next":"15"}}',
    }) as Bag;

    expect(match.template).toBe('nextjs');
    expect(match.composeFile).toBe('docker-compose.yml');
    expect(match).not.toHaveProperty('composePort');
    expect(match.reasons[match.reasons.length - 1]).toContain('docker-compose.yml too');

    const alone = RepositoryDetector.make().match(['docker-compose.yml', 'README.md'], { 'docker-compose.yml': 'services:\n  app:\n    image: ghost:5\n    ports:\n      - 2368:2368\n' });
    expect(alone).toMatchObject({ template: 'compose-file', composeFile: 'docker-compose.yml', composePort: 2368 });
});

test('Laravel Sail’s Compose file is never the way to deploy', () => {
    const sail = "services:\n  laravel.test:\n    build:\n      context: ./vendor/laravel/sail/runtimes/8.4\n    ports:\n      - '${APP_PORT:-80}:80'\n";
    const match = RepositoryDetector.make().match(['compose.yaml', 'composer.json', 'artisan'], {
        'compose.yaml': sail,
        'composer.json': JSON.stringify({ require: { 'laravel/framework': '^12.0' } }),
    }) as Bag;

    expect(match.template).toBe('laravel');
    expect(match).not.toHaveProperty('composeFile');
});

pestTest(
    'the web port is the first one published that isn’t a database’s',
    {
        short: ['ports:\n  - "8080:80"\n', 8080],
        'on 127.0.0.1': ['ports:\n  - 127.0.0.1:3000:3000\n', 3000],
        'from a variable': ["ports:\n  - '${APP_PORT:-8000}:80'\n", 8000],
        'long syntax': ['ports:\n  - target: 80\n    published: 9000\n', 9000],
        'container port only': ['ports:\n  - "3000"\n', null],
        'database first': ['db:\n  ports:\n    - 5432:5432/tcp # db\nweb:\n  ports:\n    - 80:80\n', 80],
    },
    async (compose: string, port: number | null) => {
        expect(RepositoryDetector.publishedPort(compose)).toBe(port);
    },
);

test('deploying a repository’s Compose file sends it as the stack, with no Dockerfile and the settings for it', async () => {
    const [workspace, , url] = await composeMachine();
    const owner = await ownerOf(workspace);

    (
        await actingAs(owner).postJson(url, {
            template: 'compose-file',
            service: 'shop',
            repo: 'https://github.com/example/shop.git',
            commit: 'c'.repeat(40),
            compose_file: 'deploy/compose.prod.yml',
            port: 8080,
            domain: 'shop.example.com',
            extra_env: 'DATABASE_URL=postgres://db/shop',
        })
    ).assertAccepted();

    const job = sentComposeJob()!;
    expect(job.repo).toBe('https://github.com/example/shop.git');
    expect(job.commit).toBe('c'.repeat(40));
    expect(job.compose_file).toBe('deploy/compose.prod.yml');
    expect(job.dockerfile).toBeNull();
    // PHP's json_decode(..., true) reads the empty object as []; the wire has {} (DaemonJobQueue::MAPS).
    expect(job.files).toEqual({});
    expect(job.port).toBe(8080);
    expect(job.domains).toEqual(['shop.example.com']);
    expect(job.health.path).toBe('/');
    expect(job.env.DATABASE_URL).toBe('postgres://db/shop');

    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    (await actingAs(owner).postJson(url, { template: 'compose-file', service: 'blog', repo: 'https://github.com/example/blog.git', commit: 'd'.repeat(40) })).assertAccepted();
    expect(sentComposeJob()!.compose_file).toBe('compose.yaml');
});

pestTest(
    'the Compose file stays inside the repository, and only the Compose setup takes one',
    {
        'outside the repository': ['compose-file', '../../etc/compose.yaml'],
        'an absolute path': ['compose-file', '/etc/compose.yaml'],
        'not YAML': ['compose-file', 'compose.json'],
        'a hidden folder': ['compose-file', '.git/compose.yaml'],
        'a Dockerfile app': ['custom-dockerfile', 'compose.yaml'],
    },
    async (template: string, path: string) => {
        const [workspace, , url] = await composeMachine();

        (await actingAs(await ownerOf(workspace)).postJson(url, { template, service: 'shop', repo: 'https://github.com/example/shop.git', commit: 'c'.repeat(40), compose_file: path }))
            .assertUnprocessable()
            .assertJsonValidationErrors('compose_file');

        expect(sentComposeJob()).toBeNull();
    },
);

test('a daemon from before stacks kept their folder is told to update first', async () => {
    const [workspace, , url] = await composeMachine('0.1.1-pre.37');

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'compose-file', service: 'shop', repo: 'https://github.com/example/shop.git', commit: 'c'.repeat(40) }))
        .assertUnprocessable()
        .assertJsonValidationErrors('form');

    expect(sentComposeJob()).toBeNull();
});

test('detection hands the Compose file and its port to the dialog and to MCP', async () => {
    const sha = 'a'.repeat(40);
    Http.fake({
        'api.github.com/repos/acme/app': Http.response({ default_branch: 'main', private: false, visibility: 'public' }),
        'api.github.com/repos/acme/app/commits/main': Http.response({ sha }),
        [`api.github.com/repos/acme/app/git/trees/${sha}`]: Http.response({ tree: [{ path: 'compose.yaml' }, { path: 'Dockerfile' }] }),
        [`raw.githubusercontent.com/acme/app/${sha}/compose.yaml`]: Http.response(COMPOSE_STACK),
        '*': Http.response(null, 404),
    });
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).postJson(`${workspace.url()}/services/detect`, { repository: 'https://github.com/acme/app' }))
        .assertOk()
        .assertJson({ template: 'compose-file', composeFile: 'compose.yaml', composePort: 8080 });

    const template = ServiceTemplateCatalog.make().find('compose-file')!;
    expect(template.composeFromRepo()).toBe(true);
    expect(template.controlsHost()).toBe(true);
    expect(template.toPageProps().compose).toBe('compose.yaml');
    expect(ServiceTemplateCatalog.make().find('custom-dockerfile')!.controlsHost()).toBe(false);
    expect(TemplateGuide.for(template).title).toBe('How to deploy a Docker Compose file on your own server');
    expect(TemplateGuide.for(template).byHand).not.toContain('Dockerfile');
    expect(new DetectRepository().description()).toContain('compose-file');
});

test('an app builds from a folder of its repository on a daemon that can', async () => {
    const [workspace, , url] = await composeMachine('0.1.1-pre.45');

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'nextjs', service: 'web', repo: 'https://github.com/example/mono.git', commit: 'c'.repeat(40), base_dir: 'apps/web' })).assertAccepted();

    const job = sentComposeJob()!;
    expect(job.base_dir).toBe('apps/web');
    expect(job.files).toHaveProperty(['.serveros/Dockerfile']);
});

test('without a folder the job is as it was', async () => {
    const [workspace, , url] = await composeMachine('0.1.1-pre.45');

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'nextjs', service: 'web', repo: 'https://github.com/example/mono.git', commit: 'c'.repeat(40) })).assertAccepted();

    expect(sentComposeJob()).not.toHaveProperty('base_dir');
});

test('an older daemon is told to update before building from a folder', async () => {
    const [workspace, , url] = await composeMachine('0.1.1-pre.44');

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'nextjs', service: 'web', repo: 'https://github.com/example/mono.git', commit: 'c'.repeat(40), base_dir: 'apps/web' }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ base_dir: 'too old' });

    expect(sentComposeJob()).toBeNull();
});

pestTest(
    'the folder stays inside the repository, and a Compose file takes a path instead',
    {
        'outside the repository': ['nextjs', '../etc'],
        'an absolute path': ['nextjs', '/srv/app'],
        'a dot folder': ['nextjs', 'apps/./web'],
        'a Compose app': ['compose-file', 'apps/web'],
    },
    async (template: string, folder: string) => {
        const [workspace, , url] = await composeMachine('0.1.1-pre.45');

        (await actingAs(await ownerOf(workspace)).postJson(url, { template, service: 'web', repo: 'https://github.com/example/mono.git', commit: 'c'.repeat(40), base_dir: folder }))
            .assertUnprocessable()
            .assertJsonValidationErrors('base_dir');

        expect(sentComposeJob()).toBeNull();
    },
);
