/** tests/Feature/ServiceDetectTest.php */
import { expect, test } from 'vitest';
import { Http, type FakeValue } from '@/server/httpClient';
import { RefResolver } from '@/server/mcp/tools/Deploy/RefResolver';
import { ToolError } from '@/server/mcp/ToolError';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { RepositoryDetector } from '@/server/support/ServiceTemplates/RepositoryDetector';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, pestTest } from '@tests/harness';

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

function fakeGitHubRepo(files: Record<string, string>, branch = 'main'): void {
    const sha = 'a'.repeat(40);
    const raw: Record<string, FakeValue> = {};
    for (const [path, body] of Object.entries(files)) raw[`raw.githubusercontent.com/acme/app/${sha}/${path}`] = Http.response(body);

    Http.fake({
        'api.github.com/repos/acme/app': Http.response({ default_branch: branch }),
        [`api.github.com/repos/acme/app/commits/${branch}`]: Http.response({ sha }),
        [`api.github.com/repos/acme/app/git/trees/${sha}`]: Http.response({ tree: Object.keys(files).map((path) => ({ path })) }),
        ...raw,
        '*': Http.response(null, 404),
    });
}

const detectUrl = (workspace: Workspace): string => `${workspace.url()}/services/detect`;

test('a Laravel repository is detected as a web app on its latest commit', async () => {
    fakeGitHubRepo({ 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^12.0' } }), artisan: '' });
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).postJson(detectUrl(workspace), { repository: 'https://github.com/acme/app' }))
        .assertOk()
        .assertJson({
            detected: true,
            template: 'laravel',
            framework: 'Laravel',
            type: 'Web app',
            repo: 'https://github.com/acme/app.git',
            branch: 'main',
            commit: 'a'.repeat(40),
        });
});

pestTest<[Record<string, string>, string | null, string | null]>('the detector recognises the common stacks', {
    'own Dockerfile': [{ Dockerfile: '', 'package.json': '{}' }, 'custom-dockerfile', 'App'],
    'Express API': [{ 'package.json': '{"dependencies":{"express":"^5"}}' }, 'node', 'API'],
    'Express on Bun': [{ 'package.json': '{"dependencies":{"hono":"^4"}}', 'bun.lockb': '' }, 'bun', 'API'],
    NestJS: [{ 'package.json': '{"dependencies":{"@nestjs/core":"^11"}}' }, 'nestjs', 'API'],
    Remix: [{ 'package.json': '{"dependencies":{"@remix-run/node":"^2"}}' }, 'remix', 'Web app'],
    Angular: [{ 'package.json': '{"dependencies":{"@angular/core":"^19"}}' }, 'angular', 'Static site'],
    Hugo: [{ 'hugo.toml': 'baseURL = "/"', 'package.json': '{}' }, 'hugo', 'Static site'],
    Phoenix: [{ 'mix.exs': '{:phoenix, "~> 1.7"}' }, 'phoenix', 'Web app'],
    'Next.js': [{ 'package.json': '{"dependencies":{"next":"15"}}' }, 'nextjs', 'Web app'],
    'Vite SPA': [{ 'package.json': '{"devDependencies":{"vite":"6"},"scripts":{"build":"vite build"}}' }, 'vite-spa', 'Static site'],
    FastAPI: [{ 'requirements.txt': 'fastapi==0.115\nuvicorn' }, 'fastapi', 'API'],
    Django: [{ 'pyproject.toml': 'dependencies = ["Django>=5"]' }, 'django', 'Web app'],
    Rails: [{ Gemfile: "gem 'rails', '~> 8.0'" }, 'rails', 'Web app'],
    'Go with Gin': [{ 'go.mod': 'module x\nrequire github.com/gin-gonic/gin v1.10.0' }, 'go', 'API'],
    'Rust with Axum': [{ 'Cargo.toml': '[dependencies]\naxum = "0.7"' }, 'rust', 'API'],
    'plain HTML': [{ 'index.html': '<h1>hi</h1>' }, 'static-site', 'Static site'],
    'nothing known': [{ 'README.md': '# hi' }, null, null],
}, (files, template, type) => {
    const match = RepositoryDetector.make().match(Object.keys(files), files) as Record<string, unknown> | null;

    expect(match?.template ?? null).toBe(template);
    expect(match?.type ?? null).toBe(type);
});

test('only public GitHub links are accepted', async () => {
    fakeGitHubRepo({});
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(detectUrl(workspace), { repository: 'https://gitlab.com/acme/app' }))
        .assertUnprocessable()
        .assertJsonValidationErrors('repository');

    (await actingAs(owner).postJson(detectUrl(workspace), { repository: 'https://github.com/acme/missing' }))
        .assertUnprocessable()
        .assertJsonValidationErrors('repository');
});

test('the panel’s own GitHub token only ever reads public repositories', async () => {
    config({ 'services.github.token': 'ghp_operator' });
    const sha = 'b'.repeat(40);
    Http.fake({
        'api.github.com/repos/operator/secret': Http.response({ default_branch: 'main', private: true, visibility: 'private' }),
        'api.github.com/repos/acme/app': Http.response({ default_branch: 'main', private: false, visibility: 'public' }),
        'api.github.com/repos/*/commits/*': Http.response({ sha }),
        'api.github.com/repos/*/git/trees/*': Http.response({ tree: [] }),
        '*': Http.response(null, 404),
    });
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(detectUrl(workspace), { repository: 'https://github.com/operator/secret' }))
        .assertUnprocessable()
        .assertJsonValidationErrors('repository');
    await expect(RefResolver.make().resolve('https://github.com/operator/secret', 'main', workspace)).rejects.toThrow(ToolError);
    await expect(RefResolver.make().resolve('https://github.com/operator/secret', null, workspace)).rejects.toThrow(ToolError);
    Http.assertNotSent((request) => request.url().includes('operator/secret/'));

    (await actingAs(owner).postJson(detectUrl(workspace), { repository: 'https://github.com/acme/app' }))
        .assertOk()
        .assertJson({ commit: sha });
    expect(await RefResolver.make().resolve('https://github.com/acme/app', 'main', workspace)).toEqual({ commit: sha, ref: 'main' });
    Http.assertSent((request) => request.url().includes('acme/app/commits/main') && request.hasHeader('Authorization', 'Bearer ghp_operator'));
});

test('viewers cannot detect repositories', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });

    (await actingAs(viewer).postJson(detectUrl(workspace), { repository: 'acme/app' })).assertForbidden();
});

test('a /tree/ link to a folder detects the app in that folder', async () => {
    const sha = 'a'.repeat(40);
    Http.fake({
        'api.github.com/repos/acme/app': Http.response({ default_branch: 'main' }),
        'api.github.com/repos/acme/app/commits/release%2Fv2': Http.response({ sha }),
        [`api.github.com/repos/acme/app/contents/apps/web?ref=${sha}`]: Http.response([
            { name: 'package.json', type: 'file' }, { name: 'src', type: 'dir' },
        ]),
        [`raw.githubusercontent.com/acme/app/${sha}/apps/web/package.json`]: Http.response('{"dependencies":{"next":"15"}}'),
        '*': Http.response(null, 404),
    });
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(detectUrl(workspace), { repository: 'https://github.com/acme/app/tree/release/v2/apps/web' }))
        .assertOk()
        .assertJson({ detected: true, template: 'nextjs', branch: 'release/v2', baseDir: 'apps/web', commit: sha });

    (await actingAs(owner).postJson(detectUrl(workspace), { repository: 'https://github.com/acme/app/tree/release/v2/apps/missing' }))
        .assertStatus(422).assertJsonValidationErrors({ repository: 'Couldn’t find the folder apps/missing' });
});

test('a Compose file in a folder is named by its path from the root', async () => {
    const sha = 'a'.repeat(40);
    Http.fake({
        'api.github.com/repos/acme/app': Http.response({ default_branch: 'main' }),
        'api.github.com/repos/acme/app/commits/main': Http.response({ sha }),
        [`api.github.com/repos/acme/app/contents/deploy?ref=${sha}`]: Http.response([{ name: 'compose.yaml', type: 'file' }]),
        [`raw.githubusercontent.com/acme/app/${sha}/deploy/compose.yaml`]: Http.response('services:\n  web:\n    build: .\n    ports:\n      - "8080:80"\n'),
        '*': Http.response(null, 404),
    });

    const found = await RepositoryDetector.make().detect('https://github.com/acme/app/tree/main/deploy');
    expect(found.template).toBe('compose-file');
    expect(found.composeFile).toBe('deploy/compose.yaml');
    expect(found.baseDir).toBe('deploy');
});

test('when GitHub rate limits detection, a machine that can read repositories reads it instead', async () => {
    Http.fake({ 'api.github.com/*': Http.response({ message: 'API rate limit exceeded' }, 403, { 'X-RateLimit-Remaining': '0' }) });
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ daemon_version: '0.1.1-pre.51' }).save();
    const old = await MachineFactory.new().for(workspace).create();
    await old.forceFill({ daemon_version: '0.1.1-pre.40' }).save();

    (await actingAs(owner).postJson(detectUrl(workspace), { repository: 'https://github.com/acme/app', machine: machine.id }))
        .assertUnprocessable()
        .assertJsonPath('inspect', true);

    (await actingAs(owner).postJson(detectUrl(workspace), { repository: 'https://github.com/acme/app', machine: old.id }))
        .assertUnprocessable()
        .assertJsonMissingPath('inspect')
        .assertJsonValidationErrors({ repository: 'rate limiting' });
});
