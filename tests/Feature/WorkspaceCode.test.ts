/** tests/Feature/WorkspaceCodeTest.php */
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { Http, type Request as HttpRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import type { ProjectLink } from '@/server/models/ProjectLink';
import type { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { CodePlan } from '@/server/support/Code/CodePlan';
import { CodeScreens } from '@/server/support/Code/CodeScreens';
import { parseUrl } from '@/server/support/Integrations/php';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, pestTest, route, type TestResponse } from '@tests/harness';

type Bag = Record<string, unknown>;
type File = { path: string; lines: string[] };

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

/** @return [workspace, web, db] */
async function codeWorkspace(): Promise<[Workspace, Machine, Machine]> {
    const workspace = await WorkspaceFactory.new().create({ slug: 'northwind', name: 'Northwind' });
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1', provider: 'Hetzner', region: 'fsn1' });
    const db = await MachineFactory.new().for(workspace).create({ name: 'db-1', provider: 'DigitalOcean', backup_schedule: 'daily' });
    await web
        .forceFill({
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [
                    { key: 'systemd:nginx.service', name: 'nginx', kind: 'proxy', manager: 'systemd', status: 'running', ports: [80, 443], details: { managed: 'true' } },
                    { key: 'docker:abc', name: 'scheduler', kind: 'container', manager: 'docker', status: 'running', ports: [] },
                ],
            },
        })
        .save();
    await db
        .forceFill({
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [{ key: 'systemd:postgresql.service', name: 'postgres', kind: 'database', manager: 'systemd', status: 'running', ports: [5432], details: { managed: 'true' } }],
            },
        })
        .save();
    await workspace.monitors().create({ name: 'Shop', type: 'http', url: 'https://shop.northwind.dev', interval_seconds: 60, timeout_seconds: 10, status: 'up' });

    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    const environment = await project.production();
    const app = (await project.nodes().create({ machine_id: web.id, environment_id: environment.id, name: 'web', kind: 'app' })) as ProjectNode;
    const database = (await project.nodes().create({ machine_id: db.id, environment_id: environment.id, name: 'db', kind: 'database', template: 'postgres' })) as ProjectNode;
    const link = (await project.links().create({ app_node_id: app.id, resource_node_id: database.id })) as ProjectLink;
    await link.forceFill({ state: 'applied', env: ['DATABASE_URL'] }).save();
    await DaemonJob.query().create({
        id: randomUUID(),
        machine_id: web.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'web',
        state: 'succeeded',
        command: {
            job: {
                type: 'deploy',
                service: 'web',
                repo: 'https://github.com/northwind/shop',
                commit: 'c'.repeat(40),
                domains: ['shop.northwind.dev'],
                port: 3000,
                env: { APP_KEY: 'base64:do-not-show-this', DATABASE_URL: 'postgres://shop:hunter2@db/shop', NEXT_TELEMETRY_DISABLED: '1' },
            },
        },
        result: [],
    });

    return [workspace, web, db];
}

function codeFile(response: TestResponse, path: string): string {
    for (const file of (response.inertiaProps('code') as { files: File[] }).files) {
        if (file.path === path) return file.lines.join('\n');
    }

    throw new Error(`No file ${path}`);
}

function codeGitHubApp(): void {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    config({ 'services.github_app': { id: '12345', slug: 'serveros', client_id: 'Iv1.abc', client_secret: 'shh', private_key: Buffer.from(pem).toString('base64') } });
}

/** A workspace with GitHub connected and its code going to northwind/infra, in serveros/. */
async function codeRepoWorkspace(): Promise<Workspace> {
    codeGitHubApp();
    const [workspace] = await codeWorkspace();
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'northwind', account_type: 'Organization', repository_ids: null });
    await workspace.forceFill({ code_repository: { repo: 'northwind/infra', branch: 'serveros/export', folder: 'serveros', private: true } }).save();

    return workspace;
}

/** The live shop.yml, changed the way a pull request would change it. */
async function proposedShop(workspace: Workspace): Promise<string> {
    const live = (await CodeScreens.export(workspace)).files.find((file) => file.path === 'projects/shop.yml')!;
    const yaml = live.lines.join('\n') + '\n';

    return yaml
        .replace('    port: 3000\n', '    port: 3001\n')
        .replace('  db:\n', '  cache:\n    template: redis\n    machine: db-1\n  db:\n')
        .replace('  - https://shop.northwind.dev\n', '  - https://shop.northwind.dev\n  - https://shop.northwind.dev/health\n');
}

const chunkSplit = (value: string, size: number): string => (value.match(new RegExp(`.{1,${size}}`, 'g')) ?? []).map((chunk) => chunk + '\n').join('');

/** GitHub for the code screens: open pull requests on northwind/infra, one of which changes serveros/projects/shop.yml. */
async function fakeCodeGitHub(workspace: Workspace, overrides: Record<string, unknown> = {}): Promise<void> {
    const sha = 'a'.repeat(40);
    const shop = await proposedShop(workspace);
    const routes: Record<string, unknown> = {
        'POST app/installations/42/access_tokens': Http.response({ token: 'ghs_token' }),
        'GET installation/repositories': Http.response({
            repositories: [
                { id: 1, full_name: 'northwind/infra', private: true, default_branch: 'main', pushed_at: '2026-11-20T10:00:00Z' },
                { id: 2, full_name: 'northwind/shop', private: false, default_branch: 'trunk', pushed_at: '2026-11-19T10:00:00Z' },
            ],
        }),
        'GET repos/northwind/infra/pulls': Http.response([
            {
                number: 7,
                title: 'Add Redis and a health check',
                html_url: 'https://github.com/northwind/infra/pull/7',
                user: { login: 'sam' },
                draft: false,
                head: { ref: 'add-redis', sha },
                base: { ref: 'main' },
                updated_at: '2026-11-26T10:00:00Z',
            },
            {
                number: 8,
                title: 'Fix the readme',
                html_url: 'https://github.com/northwind/infra/pull/8',
                user: { login: 'lee' },
                draft: false,
                head: { ref: 'readme', sha: 'b'.repeat(40) },
                base: { ref: 'main' },
                updated_at: '2026-11-25T10:00:00Z',
            },
        ]),
        'GET repos/northwind/infra/pulls/7/files': Http.response([
            {
                filename: 'serveros/projects/shop.yml',
                status: 'modified',
                additions: 4,
                deletions: 1,
                patch: '@@ -14,7 +14,10 @@ services:\n     port: 3000\n-    port: 3000\n+    port: 3001\n+  cache:',
            },
            { filename: 'docs/notes.md', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\\n+hi' },
        ]),
        'GET repos/northwind/infra/pulls/8/files': Http.response([{ filename: 'README.md', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\\n-a\\n+b' }]),
        'GET repos/northwind/infra/pulls/7/reviews': Http.response([
            { user: { login: 'maya' }, state: 'APPROVED', submitted_at: '2026-11-26T10:05:00Z' },
            { user: { login: 'maya' }, state: 'COMMENTED', submitted_at: '2026-11-26T10:06:00Z' },
            { user: { login: 'lee' }, state: 'CHANGES_REQUESTED', submitted_at: '2026-11-26T10:07:00Z' },
        ]),
        [`GET repos/northwind/infra/commits/${sha}/check-runs`]: Http.response({ message: 'Resource not accessible by integration' }, 403),
        'GET repos/northwind/infra/contents/serveros/projects/shop.yml': Http.response({ content: chunkSplit(Buffer.from(shop).toString('base64'), 60), encoding: 'base64' }),
        ...overrides,
    };

    Http.fake((request: HttpRequest) => {
        const path = (parseUrl(request.url())?.path ?? '').replace(/^\/+|\/+$/g, '');

        return routes[`${request.method()} ${path}`] ?? Http.response({ message: 'Not Found' }, 404);
    });
}

const sentData = (request: HttpRequest): Bag => (request.data() ?? {}) as Bag;

test('the workspace is written out as files from what it really runs', async () => {
    const [workspace] = await codeWorkspace();
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: WorkspaceRole.Member });

    const response = (await actingAs(member).get(route('workspace.code.index', workspace))).assertOk();

    response.assertInertia((page) =>
        page
            .component('workspace/code/WorkspaceCode')
            .missing('sample')
            .where('code.machines', 2)
            .where('code.services', 3)
            .where('code.monitors', 1)
            .where('code.projects', 1)
            .where('code.secrets', 1)
            .where('code.open', 'projects/shop.yml')
            .where(
                'code.files',
                (files: File[]) =>
                    JSON.stringify(files.map((file) => file.path)) ===
                    JSON.stringify(['machines/db-1.yml', 'machines/web-1.yml', 'projects/shop.yml', 'backups.yml', 'monitors.yml', 'policies.yml', 'serveros.yml']),
            )
            .where('repository', null)
            .where('defaults', { branch: 'serveros/export', folder: 'serveros' })
            .where('canManage', true),
    );

    const shop = codeFile(response, 'projects/shop.yml');
    for (const line of [
        'repo: northwind/shop',
        '    machine: web-1',
        '    domain: shop.northwind.dev',
        '      APP_KEY: ${{ secrets.APP_KEY }}',
        '      DATABASE_URL: ${{ services.db.DATABASE_URL }}',
        '      NEXT_TELEMETRY_DISABLED: ${{ vars.NEXT_TELEMETRY_DISABLED }}',
        '    template: postgres',
        '    backups: daily',
        '  - https://shop.northwind.dev',
    ]) {
        expect(shop).toContain(line);
    }
    const web = codeFile(response, 'machines/web-1.yml');
    expect(web).toContain('machine: web-1');
    expect(web).toContain('provider: hetzner');
    expect(web).toContain('    ports: [80, 443]');

    const everything = (response.inertiaProps('code') as { files: File[] }).files.flatMap((file) => file.lines).join('\n');
    expect(everything).not.toContain('do-not-show-this');
    expect(everything).not.toContain('hunter2');
});

test('needs a look lists what the files can’t describe, from the real inventory, and writes it into the file', async () => {
    const [workspace, web] = await codeWorkspace();
    const inventory = web.inventory as Bag;
    await web
        .forceFill({
            inventory: {
                ...inventory,
                services: [
                    ...(inventory.services as Bag[]),
                    { key: 'systemd:sync.service', name: 'sync', kind: 'other', manager: 'systemd', status: 'running', ports: [], details: { managed: 'true' } },
                ],
            },
        })
        .save();
    const docs = (await workspace.projects().create({ name: 'Docs' })) as Project;
    await docs.nodes().create({ machine_id: web.id, environment_id: (await docs.production()).id, name: 'docs', kind: 'app' });

    const response = (await actingAs(await ownerOf(workspace)).get(route('workspace.code.index', workspace))).assertOk();

    response.assertInertia((page) =>
        page
            .has('needsLook', 3)
            .where('needsLook.0.title', 'scheduler on web-1 isn’t managed by ServerOS')
            .where('needsLook.0.path', 'machines/web-1.yml')
            .where('needsLook.1.title', 'We can’t tell what sync on web-1 is')
            .where('needsLook.2.title', 'docs in Docs has no repository')
            .where('needsLook.2.path', 'projects/docs.yml'),
    );

    const machineFile = codeFile(response, 'machines/web-1.yml');
    expect(machineFile).toContain('# Needs a look: ServerOS found scheduler but doesn’t control it');
    expect(machineFile).toContain('# Needs a look: this file only says how sync runs');
    expect(codeFile(response, 'projects/docs.yml')).toContain('# Needs a look: docs wasn’t deployed from a GitHub repository');
    expect(codeFile(response, 'projects/shop.yml')).not.toContain('Needs a look');
});

test('a workspace with nothing in it gets the empty files and nothing to look at', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).get(route('workspace.code.index', workspace)))
        .assertOk()
        .assertInertia((page) =>
            page
                .where('code.machines', 0)
                .where('code.files', (files: File[]) => JSON.stringify(files.map((file) => file.path)) === JSON.stringify(['backups.yml', 'monitors.yml', 'policies.yml', 'serveros.yml']))
                .where('needsLook', []),
        );
});

test('only people who can manage machines are offered to connect GitHub', async () => {
    const [workspace] = await codeWorkspace();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: WorkspaceRole.Viewer });

    (await actingAs(await ownerOf(workspace)).get(route('workspace.code.index', workspace))).assertInertia((page) =>
        page.where('github.connected', false).where('github.connectUrl', route('workspace.github.app', workspace, false)),
    );

    (await actingAs(viewer).get(route('workspace.code.index', workspace))).assertInertia((page) => page.where('github.connectUrl', null).where('canManage', false));
});

test('a connected GitHub account with no repository chosen yet invents none', async () => {
    const [workspace] = await codeWorkspace();
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'Northwind-HQ', account_type: 'Organization', repository_ids: [] });

    (await actingAs(await ownerOf(workspace)).get(route('workspace.code.index', workspace))).assertInertia((page) =>
        page.where('github.connected', true).where('github.account', 'Northwind-HQ').where('github.connectUrl', null).where('repository', null).missing('sample'),
    );
});

test('the code repository is picked from the repositories the GitHub App reaches, and saving it is recorded', async () => {
    codeGitHubApp();
    const [workspace] = await codeWorkspace();
    const owner = await ownerOf(workspace);
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'northwind', account_type: 'Organization', repository_ids: null });
    await fakeCodeGitHub(workspace);
    const url = workspace.url('/code/repository');

    (await actingAs(owner).put(url, { repo: 'northwind/elsewhere', branch: 'serveros/export', folder: 'serveros' })).assertSessionHasErrors('repo');
    (await actingAs(owner).put(url, { repo: 'northwind/infra', branch: 'main', folder: 'serveros' })).assertSessionHasErrors('branch');
    (await actingAs(owner).put(url, { repo: 'northwind/infra', branch: 'serveros/export', folder: '../outside' })).assertSessionHasErrors('folder');
    expect((await workspace.fresh())!.code_repository).toBeNull();

    (await actingAs(owner).put(url, { repo: 'Northwind/Infra', branch: '', folder: '/ops/serveros/' }))
        .assertSessionHasNoErrors()
        .assertInertiaFlash('toast.message', 'Your workspace’s code goes to northwind/infra now.');

    expect((await workspace.fresh())!.code_repository).toEqual({ repo: 'northwind/infra', branch: 'serveros/export', folder: 'ops/serveros', private: true });
    const activity = await Activity.query().where('workspace_id', workspace.id).where('action', 'github.code_repository').sole();
    expect(activity.subject).toBe('northwind/infra');
    expect(activity.meta).toMatchObject({ branch: 'serveros/export', folder: 'ops/serveros' });

    (await actingAs(owner).get(route('workspace.code.index', workspace))).assertInertia((page) =>
        page
            .where('repository.repo', 'northwind/infra')
            .where('repository.folder', 'ops/serveros')
            .where('repository.url', 'https://github.com/northwind/infra')
            .where('repository.pullRequest', null),
    );
});

test('only people who can manage machines choose the code repository or open pull requests', async () => {
    const workspace = await codeRepoWorkspace();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: WorkspaceRole.Viewer });
    Http.fake();

    (await actingAs(viewer).put(workspace.url('/code/repository'), { repo: 'northwind/infra' })).assertForbidden();
    (await actingAs(viewer).post(workspace.url('/code/pull-request'))).assertForbidden();
    Http.assertNothingSent();
});

test('download zip has every file, named after the workspace', async () => {
    const [workspace] = await codeWorkspace();

    const response = (await actingAs(await ownerOf(workspace)).get(workspace.url('/code/download'))).assertOk();

    expect(response.headers.get('content-disposition')).toContain('northwind.zip');
    const bytes = Buffer.from(response.baseResponse.body as Uint8Array);
    const yauzl = await import('yauzl');
    const entries = await new Promise<Map<string, string>>((resolve, reject) =>
        yauzl.fromBuffer(bytes, { lazyEntries: true }, (err, zip) => {
            if (err) return reject(err);
            const found = new Map<string, string>();
            zip.on('entry', (entry: { fileName: string }) => {
                zip.openReadStream(entry as never, (error, stream) => {
                    if (error) return reject(error);
                    const chunks: Buffer[] = [];
                    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
                    stream.on('end', () => {
                        found.set(entry.fileName, Buffer.concat(chunks).toString('utf8'));
                        zip.readEntry();
                    });
                });
            });
            zip.on('end', () => resolve(found));
            zip.readEntry();
        }),
    );
    expect([...entries.keys()]).toEqual([
        'northwind/machines/db-1.yml',
        'northwind/machines/web-1.yml',
        'northwind/projects/shop.yml',
        'northwind/backups.yml',
        'northwind/monitors.yml',
        'northwind/policies.yml',
        'northwind/serveros.yml',
    ]);
    const shop = entries.get('northwind/projects/shop.yml')!;
    expect(shop).toContain('repo: northwind/shop');
    expect(shop.endsWith('\n')).toBe(true);
    expect(shop).not.toContain('hunter2');
});

test('open pull request writes the files to a new branch and opens one', async () => {
    const workspace = await codeRepoWorkspace();
    const owner = await ownerOf(workspace);
    await fakeCodeGitHub(workspace, {
        'GET repos/northwind/infra': Http.response({ default_branch: 'main' }),
        'GET repos/northwind/infra/git/ref/heads/main': Http.response({ object: { sha: 'base0' } }),
        'GET repos/northwind/infra/git/commits/base0': Http.response({ tree: { sha: 'tree0' } }),
        'GET repos/northwind/infra/git/trees/tree0': Http.response({
            tree: [
                { path: 'README.md', type: 'blob', sha: 'r' },
                { path: 'serveros/machines/gone.yml', type: 'blob', sha: 'g' },
                { path: 'serveros/notes.md', type: 'blob', sha: 'n' },
            ],
        }),
        'POST repos/northwind/infra/git/blobs': Http.response({ sha: 'blob1' }, 201),
        'POST repos/northwind/infra/git/trees': Http.response({ sha: 'tree1' }, 201),
        'POST repos/northwind/infra/git/commits': Http.response({ sha: 'commit1' }, 201),
        'POST repos/northwind/infra/git/refs': Http.response({ ref: 'refs/heads/serveros/export' }, 201),
        'GET repos/northwind/infra/pulls': Http.response([]),
        'POST repos/northwind/infra/pulls': Http.response({ number: 12, html_url: 'https://github.com/northwind/infra/pull/12' }, 201),
    });

    (await actingAs(owner).from(workspace.url('/code')).post(workspace.url('/code/pull-request')))
        .assertRedirect(workspace.url('/code'))
        .assertInertiaFlash('toast.message', 'Opened pull request #12 on northwind/infra.');

    expect(((await workspace.fresh())!.code_repository as Bag).pull).toEqual({ number: 12, url: 'https://github.com/northwind/infra/pull/12' });
    const activity = await Activity.query().where('workspace_id', workspace.id).where('action', 'github.code_pull_request').sole();
    expect(activity.subject).toBe('northwind/infra');
    expect(activity.meta).toMatchObject({ number: 12, updated: false });

    Http.assertSent((request: HttpRequest) => {
        if (!request.url().endsWith('/git/trees') || request.method() !== 'POST') return false;
        const data = sentData(request);
        const paths = new Map((data.tree as Bag[]).map((entry) => [String(entry.path), entry.sha ?? null]));

        return (
            data.base_tree === 'tree0' &&
            paths.has('serveros/projects/shop.yml') &&
            paths.has('serveros/serveros.yml') &&
            paths.has('serveros/machines/gone.yml') &&
            paths.get('serveros/machines/gone.yml') === null &&
            !paths.has('serveros/notes.md') &&
            !paths.has('README.md')
        );
    });
    Http.assertSent(
        (request: HttpRequest) => request.url().endsWith('/git/commits') && request.method() === 'POST' && JSON.stringify(sentData(request).parents) === JSON.stringify(['base0']),
    );
    Http.assertSent((request: HttpRequest) => request.url().endsWith('/git/refs') && sentData(request).ref === 'refs/heads/serveros/export' && sentData(request).sha === 'commit1');
    Http.assertSent(
        (request: HttpRequest) =>
            request.method() === 'POST' &&
            request.url().endsWith('/pulls') &&
            sentData(request).head === 'serveros/export' &&
            sentData(request).base === 'main' &&
            sentData(request).title === 'Northwind as code',
    );
    Http.assertSent(
        (request: HttpRequest) =>
            request.url().endsWith('/access_tokens') &&
            ((sentData(request).permissions as Bag | undefined)?.contents ?? null) === 'write' &&
            ((sentData(request).permissions as Bag | undefined)?.pull_requests ?? null) === 'write',
    );

    (await actingAs(owner).get(route('workspace.code.index', workspace))).assertInertia((page) => page.where('repository.pullRequest.number', 12));
});

test('open pull request commits on top of the branch and updates the pull request already open', async () => {
    const workspace = await codeRepoWorkspace();
    const files = (await CodeScreens.export(workspace)).files;
    const root = files.find((file) => file.path === 'serveros.yml')!.lines.join('\n') + '\n';
    const rootBytes = Buffer.from(root);
    await fakeCodeGitHub(workspace, {
        'GET repos/northwind/infra': Http.response({ default_branch: 'main' }),
        'GET repos/northwind/infra/git/ref/heads/serveros/export': Http.response({ object: { sha: 'head1' } }),
        'GET repos/northwind/infra/git/commits/head1': Http.response({ tree: { sha: 'tree1' } }),
        'GET repos/northwind/infra/git/trees/tree1': Http.response({
            tree: [
                {
                    path: 'serveros/serveros.yml',
                    type: 'blob',
                    sha: createHash('sha1')
                        .update(Buffer.concat([Buffer.from(`blob ${rootBytes.length}\0`), rootBytes]))
                        .digest('hex'),
                },
            ],
        }),
        'POST repos/northwind/infra/git/blobs': Http.response({ sha: 'blob2' }, 201),
        'POST repos/northwind/infra/git/trees': Http.response({ sha: 'tree2' }, 201),
        'POST repos/northwind/infra/git/commits': Http.response({ sha: 'commit2' }, 201),
        'PATCH repos/northwind/infra/git/refs/heads/serveros/export': Http.response({ ref: 'refs/heads/serveros/export' }),
        'GET repos/northwind/infra/pulls': Http.response([{ number: 12, html_url: 'https://github.com/northwind/infra/pull/12' }]),
    });

    (await actingAs(await ownerOf(workspace)).post(workspace.url('/code/pull-request')))
        .assertRedirect()
        .assertInertiaFlash('toast.message', 'Updated pull request #12 on northwind/infra.');

    Http.assertSent((request: HttpRequest) => request.method() === 'PATCH' && sentData(request).sha === 'commit2' && sentData(request).force === false);
    Http.assertSent(
        (request: HttpRequest) => request.method() === 'POST' && request.url().endsWith('/git/commits') && JSON.stringify(sentData(request).parents) === JSON.stringify(['head1']),
    );
    Http.assertSent(
        (request: HttpRequest) =>
            request.method() === 'POST' && request.url().endsWith('/git/trees') && !(sentData(request).tree as Bag[]).some((entry) => entry.path === 'serveros/serveros.yml'),
    );
    Http.assertNotSent((request: HttpRequest) => request.method() === 'POST' && request.url().endsWith('/pulls'));
    Http.assertNotSent((request: HttpRequest) => request.method() === 'POST' && request.url().endsWith('/git/refs'));
    expect((await Activity.query().where('action', 'github.code_pull_request').sole()).meta).toMatchObject({ updated: true });
});

pestTest(
    'open pull request says plainly when GitHub turns it down, and changes nothing',
    {
        gone: [404, {}, 'ServerOS can’t find northwind/infra. It may have been renamed or deleted, or taken out of ServerOS’s GitHub App.'],
        'not allowed': [403, {}, 'ServerOS’s GitHub App isn’t allowed to do that in northwind/infra. Check what it can reach in Settings › GitHub.'],
        'rate limited': [403, { 'X-RateLimit-Remaining': '0' }, 'GitHub’s rate limit was hit. Try again in a few minutes.'],
    },
    async (status: number, headers: Record<string, string>, message: string) => {
        const workspace = await codeRepoWorkspace();
        await fakeCodeGitHub(workspace, { 'GET repos/northwind/infra': Http.response({ message: 'nope' }, status, headers) });

        (await actingAs(await ownerOf(workspace)).post(workspace.url('/code/pull-request')))
            .assertRedirect()
            .assertInertiaFlash('toast.type', 'error')
            .assertInertiaFlash('toast.message', message);

        expect((await workspace.fresh())!.code_repository).not.toHaveProperty('pull');
        expect(await Activity.query().where('action', 'github.code_pull_request').exists()).toBe(false);
        Http.assertNotSent((request: HttpRequest) => request.method() === 'POST' && request.url().includes('/git/'));
    },
);

test('open pull request needs a repository first', async () => {
    codeGitHubApp();
    const [workspace] = await codeWorkspace();
    Http.fake();

    (await actingAs(await ownerOf(workspace)).post(workspace.url('/code/pull-request'))).assertInertiaFlash('toast.message', 'Pick a repository for your workspace’s code first.');
    Http.assertNothingSent();
});

test('review changes reads the real open pull request that changes the files, its diff and its reviews', async () => {
    const workspace = await codeRepoWorkspace();
    const db = await Machine.query().where('name', 'db-1').sole();
    const web = await Machine.query().where('name', 'web-1').sole();
    await fakeCodeGitHub(workspace);

    (await actingAs(await ownerOf(workspace)).get(route('workspace.code.changes', workspace))).assertOk().assertInertia((page) =>
        page
            .component('workspace/code/ReviewChanges')
            .missing('sample')
            .where('error', null)
            .has('pullRequests', 1)
            .where('pullRequests.0.number', 7)
            .where('pullRequest.number', 7)
            .where('pullRequest.title', 'Add Redis and a health check')
            .where('pullRequest.author', 'sam')
            .where('pullRequest.from', 'add-redis')
            .where('pullRequest.to', 'main')
            .where('pullRequest.commit', 'aaaaaaa')
            .where('pullRequest.url', 'https://github.com/northwind/infra/pull/7')
            .has('pullRequest.files', 1)
            .where('pullRequest.files.0.path', 'serveros/projects/shop.yml')
            .where('pullRequest.files.0.lines.0', { no: null, sign: '@', text: '@@ -14,7 +14,10 @@ services:' })
            .where('pullRequest.files.0.lines.2', { no: 15, sign: '-', text: '    port: 3000' })
            .where('pullRequest.files.0.lines.3', { no: 15, sign: '+', text: '    port: 3001' })
            .where('pullRequest.reviews', [
                { author: 'maya', state: 'approved', at: '2026-11-26T10:05:00Z' },
                { author: 'lee', state: 'changes_requested', at: '2026-11-26T10:07:00Z' },
            ])
            .where('pullRequest.checks', null)
            .has('pullRequest.changes', 3)
            .where('pullRequest.changes.0.op', 'change')
            .where('pullRequest.changes.0.title', 'Change web: set port to 3001')
            .where('pullRequest.changes.0.path', 'services.web')
            .where('pullRequest.changes.0.machine.name', 'web-1')
            .where('pullRequest.changes.0.risk', { tone: 'amber', label: 'Restarts web' })
            .where('pullRequest.changes.1.op', 'add')
            .where('pullRequest.changes.1.title', 'Add cache on db-1')
            .where('pullRequest.changes.1.logo', 'redis')
            .where('pullRequest.changes.2.title', 'Add a monitor for https://shop.northwind.dev/health')
            .where('pullRequest.unreadable', [])
            .where('pullRequest.machines', [
                { id: db.id, name: 'db-1', provider: 'DigitalOcean', changes: 1 },
                { id: web.id, name: 'web-1', provider: 'Hetzner', changes: 1 },
            ]),
    );
});

test('review changes keeps GitHub’s answers for a minute', async () => {
    const workspace = await codeRepoWorkspace();
    const owner = await ownerOf(workspace);
    await fakeCodeGitHub(workspace);

    (await actingAs(owner).get(route('workspace.code.changes', workspace))).assertOk();
    (await actingAs(owner).get(route('workspace.code.changes', workspace))).assertOk();

    const pulls = Http.recorded().filter(([request]) => (parseUrl(request.url())?.path ?? '').endsWith('/repos/northwind/infra/pulls'));
    expect(pulls).toHaveLength(1);
});

test('the plan compares a pull request’s files with what runs now, line by line', async () => {
    const [workspace] = await codeWorkspace();
    const live = {
        'projects/shop.yml': [
            'project: shop',
            'services:',
            '  web:',
            '    machine: web-1',
            '    port: 3000',
            '  search:',
            '    template: meilisearch',
            '    machine: web-1',
            'monitors:',
            '  - https://shop.dev',
        ],
    };
    const proposed =
        [
            'project: shop',
            'environment: staging',
            'services:',
            '  web:',
            '    machine: web-1',
            '    port: 3001',
            '    env:',
            '      REDIS_URL: ${{ services.cache.url }}',
            'monitors:',
            '  - https://shop.dev',
            '  - https://shop.dev/health',
        ].join('\n') + '\n';

    const plan = CodePlan.make(
        live,
        [
            { path: 'projects/shop.yml', content: proposed },
            { path: 'projects/broken.yml', content: 'services: [\n' },
            { path: 'machines/web-2.yml', content: 'machine: web-2\nprovider: hetzner\n' },
        ],
        (await workspace.machines().get()) as Machine[],
    );

    expect(plan.changes.map((change) => [change.op, change.title, change.path])).toEqual([
        ['add', 'Set environment of shop to staging', 'environment'],
        ['change', 'Change web: set port to 3001, add env.REDIS_URL', 'services.web'],
        ['remove', 'Remove search from web-1', 'services.search'],
        ['add', 'Add a monitor for https://shop.dev/health', 'monitors[1]'],
        ['add', 'Add the machine web-2', ''],
    ]);
    expect(plan.changes[1].diff).toEqual([
        { no: 4, sign: ' ', text: '  web:' },
        { no: 5, sign: ' ', text: '    machine: web-1' },
        { no: 5, sign: '-', text: '    port: 3000' },
        { no: 6, sign: '+', text: '    port: 3001' },
        { no: 7, sign: '+', text: '    env:' },
        { no: 8, sign: '+', text: '      REDIS_URL: ${{ services.cache.url }}' },
    ]);
    expect(plan.changes[2].risk).toEqual({ tone: 'red', label: 'Holds data' });
    expect(plan.changes[2].diff).toEqual([
        { no: 6, sign: '-', text: '  search:' },
        { no: 7, sign: '-', text: '    template: meilisearch' },
        { no: 8, sign: '-', text: '    machine: web-1' },
    ]);
    expect(plan.changes[3].diff).toEqual([{ no: 11, sign: '+', text: '  - https://shop.dev/health' }]);
    expect(plan.unreadable).toEqual(['projects/broken.yml']);
});

test('review changes says when there are no pull requests to review', async () => {
    const workspace = await codeRepoWorkspace();
    await fakeCodeGitHub(workspace, { 'GET repos/northwind/infra/pulls': Http.response([]) });

    (await actingAs(await ownerOf(workspace)).get(route('workspace.code.changes', workspace))).assertInertia((page) =>
        page.where('repository.repo', 'northwind/infra').where('pullRequests', []).where('pullRequest', null).where('error', null),
    );
});

test('review changes says plainly when GitHub can’t be read, without breaking the page', async () => {
    const workspace = await codeRepoWorkspace();
    await fakeCodeGitHub(workspace, { 'GET repos/northwind/infra/pulls': Http.response({ message: 'API rate limit exceeded' }, 403, { 'X-RateLimit-Remaining': '0' }) });

    (await actingAs(await ownerOf(workspace)).get(route('workspace.code.changes', workspace)))
        .assertOk()
        .assertInertia((page) => page.where('pullRequest', null).where('error', 'GitHub’s rate limit was hit. Try again in a few minutes.'));
});

test('review changes asks for GitHub and a repository before reading anything', async () => {
    const [workspace] = await codeWorkspace();
    const owner = await ownerOf(workspace);
    Http.fake();

    (await actingAs(owner).get(route('workspace.code.changes', workspace)))
        .assertOk()
        .assertInertia((page) => page.where('github.connected', false).where('repository', null).where('pullRequests', []).where('pullRequest', null).missing('sample'));

    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'northwind', account_type: 'Organization', repository_ids: null });
    (await actingAs(owner).get(route('workspace.code.changes', workspace))).assertInertia((page) =>
        page.where('github.connected', true).where('repository', null).where('pullRequest', null),
    );
    Http.assertNothingSent();
});

test('set up code reads the project’s repository, branch and commit from its last deploy', async () => {
    const [workspace, web] = await codeWorkspace();
    const owner = await ownerOf(workspace);
    await web.forceFill({ app_settings: { web: { deploy_on_push: true, push_branch: 'release' } } }).save();
    const docs = (await workspace.projects().create({ name: 'Docs' })) as Project;
    await docs.forceFill({ created_at: now().subDay() }).save();
    await docs.nodes().create({ machine_id: web.id, environment_id: (await docs.production()).id, name: 'docs', kind: 'app' });

    (await actingAs(owner).get(route('workspace.code.setup', workspace))).assertOk().assertInertia((page) =>
        page
            .component('workspace/code/SetUpCode')
            .missing('sample')
            .where('project.name', 'Shop')
            .where('project.environment', 'Production')
            .where('source.app', 'web')
            .where('source.repo', 'northwind/shop')
            .where('source.url', 'https://github.com/northwind/shop')
            .where('source.branch', 'release')
            .where('source.commit', 'ccccccc')
            .where('source.upload', false)
            .where('source.deployed', true)
            .where('source.stack', null)
            .where('mcpUrl', route('mcp', { workspace: 'northwind' }))
            .has('projects', 2),
    );

    (await actingAs(owner).get(route('workspace.code.setup', { workspace, project: docs.uid }))).assertInertia((page) =>
        page.where('project.name', 'Docs').where('source.repo', null).where('source.deployed', false).where('source.branch', null),
    );
});

test('set up code takes the branch from GitHub when pushes don’t deploy, and the stack ServerOS recognised', async () => {
    codeGitHubApp();
    const [workspace] = await codeWorkspace();
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'northwind', account_type: 'Organization', repository_ids: null });
    await fakeCodeGitHub(workspace);
    const project = (await workspace.projects().firstOrFail()) as Project;
    await project.nodes().where('name', 'web').update({ template: 'nextjs' });

    (await actingAs(await ownerOf(workspace)).get(route('workspace.code.setup', workspace))).assertInertia((page) =>
        page.where('source.branch', 'trunk').where('source.stack', { slug: 'nextjs', name: 'Next.js' }),
    );
});

test('set up code says it was an upload rather than invent a repository', async () => {
    const [workspace] = await codeWorkspace();
    await (await DaemonJob.query().where('service', 'web').sole())
        .forceFill({ command: { job: { type: 'deploy', service: 'web', repo: `https://panel.test/api/deploy-sources/${'x'.repeat(48)}.git` } } })
        .save();

    (await actingAs(await ownerOf(workspace)).get(route('workspace.code.setup', workspace))).assertInertia((page) =>
        page.where('source.repo', null).where('source.url', null).where('source.upload', true),
    );
});

test('set up code says so when there is no project yet', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await MachineFactory.new().for(workspace).create();

    (await actingAs(await ownerOf(workspace)).get(route('workspace.code.setup', workspace)))
        .assertOk()
        .assertInertia((page) => page.where('project', null).where('source', null).missing('sample'));
});

test('two projects with the same name get their own files', async () => {
    const [workspace] = await codeWorkspace();
    await workspace.projects().create({ name: 'shop' });

    (await actingAs(await ownerOf(workspace)).get(route('workspace.code.index', workspace))).assertInertia((page) =>
        page
            .where(
                'code.files',
                (files: File[]) => JSON.stringify(files.map((file) => file.path).filter((path) => path.startsWith('projects/'))) === JSON.stringify(['projects/shop.yml', 'projects/shop-2.yml']),
            )
            .where('code.open', 'projects/shop-2.yml'),
    );
});
