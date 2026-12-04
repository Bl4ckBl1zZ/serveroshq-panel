/** tests/Feature/GitHubAppTest.php */
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { dataGet, Http, httpBuildQuery, type Request as HttpRequest } from '@/server/httpClient';
import type { TestResponse } from '@tests/harness';
import { now } from '@/server/laravel/clock';
import { encryptString } from '@/server/laravel/encrypter';
import { DaemonJob } from '@/server/models/DaemonJob';
import { GitHubInstallation } from '@/server/models/GitHubInstallation';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, route } from '@tests/harness';

type Bag = Record<string, unknown>;

beforeEach(() => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    config({
        'services.github_app': { id: '12345', slug: 'serveros', client_id: 'Iv1.abc', client_secret: 'shh', private_key: Buffer.from(pem).toString('base64') },
    });
});

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function connectedWorkspace(login = 'acme'): Promise<[Workspace, GitHubInstallation]> {
    const workspace = await WorkspaceFactory.new().create();
    const installation = (await workspace.githubInstallations().create({ installation_id: 777, account_login: login, account_type: 'Organization' })) as GitHubInstallation;

    return [workspace, installation];
}

function workspaceUrl(workspace: Workspace, path: string): string {
    return workspace.url() + path;
}

/** $response->json('repositories.*.name'): the harness's json() path has no wildcard, data_get does. */
const repositoryNames = (response: TestResponse): unknown => dataGet(response.json(), 'repositories.*.name');

const b64json = (part: string): Bag => JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as Bag;

test('a token is minted for just the one repository, signed as the app, and reused', async () => {
    const [workspace] = await connectedWorkspace();
    Http.fake({ 'api.github.com/app/installations/777/access_tokens': Http.response({ token: 'ghs_one' }, 201) });

    const github = GitHubApp.make();
    expect(await github.tokenFor(workspace, 'ACME', 'secret-app')).toBe('ghs_one');
    expect(await github.tokenFor(workspace, 'acme', 'secret-app')).toBe('ghs_one');
    expect(await github.tokenFor(workspace, 'someone-else', 'secret-app')).toBeNull();

    Http.assertSentCount(1);
    Http.assertSent((request: HttpRequest) => {
        const [header, payload] = (request.header('Authorization')[0] ?? '').replace(/^.*?Bearer /, '').split('.');
        const data = request.data() as Bag;

        return (
            JSON.stringify(data.repositories) === JSON.stringify(['secret-app']) &&
            JSON.stringify(data.permissions) === JSON.stringify({ contents: 'read', metadata: 'read' }) &&
            b64json(header).alg === 'RS256' &&
            b64json(payload).iss === '12345'
        );
    });
});

test('an installation removed on GitHub is forgotten here', async () => {
    const [workspace] = await connectedWorkspace();
    Http.fake({ 'api.github.com/*': Http.response([], 404) });

    expect(await GitHubApp.make().tokenFor(workspace, 'acme', 'secret-app')).toBeNull();
    expect(await GitHubInstallation.query().count()).toBe(0);
});

test('a private repository is detected with the workspace’s token', async () => {
    const [workspace] = await connectedWorkspace();
    Http.fake({
        'api.github.com/app/installations/777/access_tokens': Http.response({ token: 'ghs_read' }, 201),
        'api.github.com/repos/acme/secret-app': (r: HttpRequest) => (r.hasHeader('Authorization', 'Bearer ghs_read') ? Http.response({ default_branch: 'main' }) : Http.response([], 404)),
        'api.github.com/repos/acme/secret-app/commits/main': Http.response({ sha: 'a'.repeat(40) }),
        'api.github.com/repos/acme/secret-app/git/trees/*': Http.response({ tree: [{ path: 'Dockerfile' }] }),
    });

    (await actingAs(await ownerOf(workspace)).postJson(workspaceUrl(workspace, '/services/detect'), { repository: 'https://github.com/acme/secret-app' }))
        .assertOk()
        .assertJsonPath('commit', 'a'.repeat(40));
});

test('a private repository says how to connect GitHub, or to share it', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    Http.fake({ 'api.github.com/app/*': Http.response([], 422), 'api.github.com/*': Http.response([], 404) });

    (await actingAs(owner).postJson(workspaceUrl(workspace, '/services/detect'), { repository: 'acme/secret-app' }))
        .assertUnprocessable()
        .assertJsonPath('errors.repository.0', (m: string) => m.includes('connect GitHub in Settings'));

    await workspace.githubInstallations().create({ installation_id: 9, account_login: 'acme' });
    (await actingAs(owner).postJson(workspaceUrl(workspace, '/services/detect'), { repository: 'acme/secret-app' })).assertJsonPath('errors.repository.0', (m: string) =>
        m.includes('shared with ServerOS'),
    );
});

test('a private deploy goes with a fresh token that is never stored', async () => {
    const [workspace] = await connectedWorkspace();
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({
        'api.github.com/app/installations/777/access_tokens': Http.response({ token: 'ghs_deploy' }, 201),
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
    });
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ uid: randomUUID(), last_seen_at: now(), daemon_version: '0.1.1-pre.10' }).save();

    const job = await DaemonJobQueue.make().deploy(machine, await ownerOf(workspace), {
        type: 'deploy',
        service: 'api',
        repo: 'https://github.com/acme/secret-app.git',
        commit: 'b'.repeat(40),
    });

    Http.assertSent((r: HttpRequest) => r.url().endsWith('/commands') && ((r.data() as { command?: { job?: Bag } }).command?.job?.repo_token ?? null) === 'ghs_deploy');
    expect(((await DaemonJob.query().findOrFail(job.id)).command as { job: Bag }).job).not.toHaveProperty('repo_token');
});

test('an old daemon is told to update rather than failing to clone', async () => {
    const [workspace] = await connectedWorkspace();
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ 'api.github.com/*': Http.response({ token: 'ghs_deploy' }, 201), '127.0.0.1:8090/*': Http.response([], 202) });
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ uid: randomUUID(), last_seen_at: now(), daemon_version: '0.1.1-pre.7' }).save();

    await expect(
        DaemonJobQueue.make().deploy(machine, await ownerOf(workspace), { type: 'deploy', service: 'api', repo: 'https://github.com/acme/secret-app', commit: 'b'.repeat(40) }),
    ).rejects.toThrow('too old to deploy private repositories');
});

test('connecting sends you to install the app, and back here once GitHub confirms it’s yours', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    const location = (await actingAs(owner).get(workspaceUrl(workspace, '/settings/github/connect'))).headers.get('location') ?? '';
    expect(location.startsWith('https://github.com/apps/serveros/installations/new?state=')).toBe(true);
    const state = decodeURIComponent(location.slice(location.indexOf('state=') + 'state='.length).replace(/\+/g, ' '));

    Http.fake({
        'github.com/login/oauth/access_token': Http.response({ access_token: 'ghu_user' }),
        'api.github.com/app/installations/4242': Http.response({ account: { login: 'acme', type: 'Organization', id: 9 } }),
        'api.github.com/user/memberships/orgs/acme': Http.response({ state: 'active', role: 'admin' }),
    });

    (await actingAs(owner).get('/github/setup?' + httpBuildQuery({ installation_id: 4242, setup_action: 'install', code: 'abc', state }))).assertRedirect(
        `${workspace.url()}/settings/general`,
    );

    const installation = (await workspace.githubInstallations().sole()) as GitHubInstallation;
    expect({
        installation_id: installation.installation_id,
        account_login: installation.account_login,
        account_type: installation.account_type,
        repository_ids: installation.repository_ids,
    }).toEqual({ installation_id: 4242, account_login: 'acme', account_type: 'Organization', repository_ids: null });
});

test('someone else’s installation id, or someone else’s state, connects nothing', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const state = encryptString(JSON.stringify({ workspace: workspace.id, user: (await ownerOf(workspace)).id, at: now().getTimestamp() }));
    Http.fake({
        'github.com/login/oauth/access_token': Http.response({ access_token: 'ghu_user' }),
        'api.github.com/user/installations*': Http.response({ installations: [{ id: 1 }] }),
    });

    await actingAs(await ownerOf(workspace)).get('/github/setup?' + httpBuildQuery({ installation_id: 4242, code: 'abc', state }));
    (await actingAs(await UserFactory.new().create()).get('/github/setup?' + httpBuildQuery({ installation_id: 1, code: 'abc', state }))).assertRedirect(route('workspaces.index'));

    expect(await GitHubInstallation.query().count()).toBe(0);
});

async function setupWith(workspace: Workspace, installation: number): Promise<void> {
    const owner = await ownerOf(workspace);
    const state = encryptString(JSON.stringify({ workspace: workspace.id, user: owner.id, at: now().getTimestamp() }));

    (await actingAs(owner).get('/github/setup?' + httpBuildQuery({ installation_id: installation, code: 'abc', state }))).assertRedirect(`${workspace.url()}/settings/general`);
}

test('an org member who can only read one of its repositories can’t connect its installation', async () => {
    const workspace = await WorkspaceFactory.new().create();
    Http.fake({
        'github.com/login/oauth/access_token': Http.response({ access_token: 'ghu_member' }),
        'api.github.com/app/installations/42': Http.response({ account: { login: 'victim-org', type: 'Organization', id: 9 } }),
        'api.github.com/user/memberships/orgs/victim-org': Http.response({ state: 'active', role: 'member' }),
        'api.github.com/user/installations/42/repositories*': Http.response({ repositories: [{ id: 1, permissions: { admin: false, push: false, pull: true } }] }),
        'api.github.com/user/installations*': Http.response({ installations: [{ id: 42 }] }),
        'api.github.com/app/installations/42/access_tokens': Http.response({ token: 'ghs_list' }, 201),
        'api.github.com/installation/repositories*': Http.response({ repositories: [{ id: 1 }, { id: 2 }] }),
    });

    await setupWith(workspace, 42);

    expect(await GitHubInstallation.query().count()).toBe(0);
});

test('a GitHub user installation only connects for that user', async () => {
    const workspace = await WorkspaceFactory.new().create();
    Http.fake({
        'github.com/login/oauth/access_token': Http.response({ access_token: 'ghu_other' }),
        'api.github.com/app/installations/55': Http.response({ account: { login: 'liam', type: 'User', id: 31 } }),
        'api.github.com/user': Http.response({ id: 99, login: 'collaborator' }),
        'api.github.com/user/installations*': Http.response({ installations: [{ id: 55 }] }),
    });

    await setupWith(workspace, 55);

    expect(await GitHubInstallation.query().count()).toBe(0);
});

test('an admin of every repository it shares connects it, and gets tokens for just those', async () => {
    const workspace = await WorkspaceFactory.new().create();
    Http.fake({
        'github.com/login/oauth/access_token': Http.response({ access_token: 'ghu_admin' }),
        'api.github.com/app/installations/42': Http.response({ account: { login: 'acme', type: 'Organization', id: 9 } }),
        'api.github.com/user/memberships/orgs/acme': Http.response({ message: 'Resource not accessible by integration' }, 403),
        'api.github.com/user/installations/42/repositories*': Http.response({
            repositories: [
                { id: 2, permissions: { admin: true } },
                { id: 1, permissions: { admin: true } },
            ],
        }),
        'api.github.com/app/installations/42/access_tokens': (r: HttpRequest) => {
            const first = ((r.data() as Bag).repositories as string[] | undefined)?.[0] ?? null;
            if (first === 'shop') return Http.response({ token: 'ghs_shop', repositories: [{ id: 1 }] }, 201);
            if (first === 'added-later') return Http.response({ token: 'ghs_later', repositories: [{ id: 3 }] }, 201);

            return Http.response({ token: 'ghs_list' }, 201);
        },
        'api.github.com/installation/repositories*': Http.response({ repositories: [{ id: 1 }, { id: 2 }] }),
    });

    await setupWith(workspace, 42);

    expect(((await workspace.githubInstallations().sole()) as GitHubInstallation).repository_ids).toEqual([1, 2]);
    expect(await GitHubApp.make().tokenFor(workspace, 'acme', 'shop')).toBe('ghs_shop');
    expect(await GitHubApp.make().writeTokenFor(workspace, 'acme', 'added-later')).toBeNull();
    expect(await GitHubApp.make().tokenFor(workspace, 'acme', 'added-later')).toBeNull();
});

test('a cached token from one workspace’s link isn’t handed to another', async () => {
    const [owner] = await connectedWorkspace();
    const limited = await WorkspaceFactory.new().create();
    await limited.githubInstallations().create({ installation_id: 777, account_login: 'acme', repository_ids: [1] });
    Http.fake({ 'api.github.com/app/installations/777/access_tokens': Http.response({ token: 'ghs_secret', repositories: [{ id: 2 }] }, 201) });

    expect(await GitHubApp.make().tokenFor(owner, 'acme', 'secret-app')).toBe('ghs_secret');
    expect(await GitHubApp.make().tokenFor(limited, 'acme', 'secret-app')).toBeNull();
});

test('the settings page lists connections, and one can be disconnected', async () => {
    const [workspace, installation] = await connectedWorkspace();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(workspaceUrl(workspace, '/settings/general'))).assertInertia((page) =>
        page.where('github.0.account', 'acme').where('github.0.manageUrl', 'https://github.com/organizations/acme/settings/installations/777'),
    );

    (await actingAs(owner).delete(workspaceUrl(workspace, `/settings/github/${installation.id}`))).assertRedirect();
    expect(await GitHubInstallation.query().count()).toBe(0);
});

test('the settings page says how many repositories each connection reaches', async () => {
    const [workspace] = await connectedWorkspace();
    await workspace.githubInstallations().create({ installation_id: 778, account_login: 'sam-carter', account_type: 'User', repository_ids: [11, 12, 13] });

    (await actingAs(await ownerOf(workspace)).get(workspaceUrl(workspace, '/settings/general'))).assertInertia((page) =>
        page
            .where('github.0.account', 'acme')
            .where('github.0.repositories', null)
            .where('github.1.account', 'sam-carter')
            .where('github.1.organisation', false)
            .where('github.1.repositories', 3),
    );
});

test('without the app in the env there’s nothing to connect', async () => {
    config({ 'services.github_app.private_key': null });
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(workspaceUrl(workspace, '/settings/general'))).assertInertia((page) => page.where('github', null).where('githubApp', false));
    (await actingAs(owner).get(workspaceUrl(workspace, '/settings/github/connect'))).assertNotFound();
});

test('if GitHub comes back without the state, the session still knows the workspace', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    await actingAs(owner).get(workspaceUrl(workspace, '/settings/github/connect'));
    Http.fake({
        'github.com/login/oauth/access_token': Http.response({ access_token: 'ghu_user' }),
        'api.github.com/app/installations/55': Http.response({ account: { login: 'liam', type: 'User', id: 31 } }),
        'api.github.com/user': Http.response({ id: 31, login: 'liam' }),
    });

    (await actingAs(owner).get('/github/setup?' + httpBuildQuery({ installation_id: 55, setup_action: 'install', code: 'abc' }))).assertRedirect(`${workspace.url()}/settings/general`);

    expect(await workspace.githubInstallations().value('account_login')).toBe('liam');
});

test('the slug works even when the whole public link was pasted', async () => {
    config({ 'services.github_app.slug': 'https://github.com/apps/serveroshq/' });

    expect(await GitHubApp.make().installUrl('s')).toBe('https://github.com/apps/serveroshq/installations/new?state=s');
});

function githubRepositories(owner: string, ...ids: number[]): Bag[] {
    return ids.map((id) => ({ id, full_name: `${owner}/repo-${id}`, private: id === 1, default_branch: 'main', pushed_at: `2026-01-0${id}T00:00:00Z` }));
}

test('the deploy dialog lists only this workspace’s repositories, within a limited connection', async () => {
    const [workspace, installation] = await connectedWorkspace();
    await installation.update({ repository_ids: [1, 2] });
    const other = await WorkspaceFactory.new().create();
    await other.githubInstallations().create({ installation_id: 888, account_login: 'theirs' });
    Http.fake({
        'api.github.com/app/installations/777/access_tokens': Http.response({ token: 'ghs_acme' }, 201),
        'api.github.com/app/installations/888/access_tokens': Http.response({ token: 'ghs_theirs' }, 201),
        'api.github.com/installation/repositories*': (r: HttpRequest) =>
            Http.response({ repositories: r.hasHeader('Authorization', 'Bearer ghs_acme') ? githubRepositories('acme', 1, 2, 3) : githubRepositories('theirs', 4) }),
    });

    const mine = (await actingAs(await ownerOf(workspace)).getJson(workspaceUrl(workspace, '/github/repositories')))
        .assertOk()
        .assertJson({ enabled: true, connected: true })
        .assertJsonPath('repositories.1.private', true);
    expect(repositoryNames(mine)).toStrictEqual(['acme/repo-2', 'acme/repo-1']);

    const theirs = (await actingAs(await ownerOf(other)).getJson(workspaceUrl(other, '/github/repositories'))).assertOk();
    expect(repositoryNames(theirs)).toStrictEqual(['theirs/repo-4']);

    (await actingAs(await ownerOf(other)).getJson(workspaceUrl(workspace, '/github/repositories'))).assertForbidden();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).getJson(workspaceUrl(workspace, '/github/repositories'))).assertForbidden();
    (await actingAs(viewer).getJson(workspaceUrl(workspace, '/github/repositories/acme/repo-1/branches'))).assertForbidden();
});

test('the repository list says when GitHub isn’t set up or nothing is connected', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    Http.fake();

    (await actingAs(owner).getJson(workspaceUrl(workspace, '/github/repositories'))).assertOk().assertExactJson({ enabled: true, connected: false, accounts: [], repositories: [] });

    await workspace.githubInstallations().create({ installation_id: 777, account_login: 'acme' });
    config({ 'services.github_app': [] });
    (await actingAs(owner).getJson(workspaceUrl(workspace, '/github/repositories'))).assertOk().assertExactJson({ enabled: false, connected: false, accounts: [], repositories: [] });
    Http.assertNothingSent();
});

test('a connection removed on GitHub drops out of the repository list', async () => {
    const [workspace] = await connectedWorkspace();
    Http.fake({ 'api.github.com/app/installations/777/access_tokens': Http.response([], 404) });

    (await actingAs(await ownerOf(workspace)).getJson(workspaceUrl(workspace, '/github/repositories'))).assertOk().assertJsonPath('repositories', []);
    expect(await GitHubInstallation.query().count()).toBe(0);
});

test('a failed repository list isn’t kept, and changing a connection forgets the list', async () => {
    const [workspace, installation] = await connectedWorkspace();
    const owner = await ownerOf(workspace);
    let up = false;
    Http.fake({
        'api.github.com/app/installations/777/access_tokens': () => (up ? Http.response({ token: 'ghs_acme' }, 201) : Http.response([], 500)),
        'api.github.com/installation/repositories*': Http.response({ repositories: githubRepositories('acme', 1, 2) }),
    });
    const list = async () => repositoryNames(await actingAs(owner).getJson(workspaceUrl(workspace, '/github/repositories')));

    expect(await list()).toEqual([]);
    up = true;
    expect(await list()).toEqual(['acme/repo-2', 'acme/repo-1']);
    const sent = Http.recorded().length;
    expect(await list()).toEqual(['acme/repo-2', 'acme/repo-1']);
    expect(Http.recorded()).toHaveLength(sent);

    await installation.update({ repository_ids: [1] });
    expect(await list()).toEqual(['acme/repo-1']);
    await installation.delete();
    expect(await list()).toEqual([]);
});

test('branches come with the workspace’s token, or the operator’s for a public repository only', async () => {
    const [workspace] = await connectedWorkspace();
    const owner = await ownerOf(workspace);
    config({ 'services.github.token': 'ghp_operator' });
    Http.fake({
        'api.github.com/app/installations/777/access_tokens': (r: HttpRequest) =>
            JSON.stringify((r.data() as Bag).repositories) === JSON.stringify(['secret-app']) ? Http.response({ token: 'ghs_read' }, 201) : Http.response([], 422),
        'api.github.com/repos/acme/secret-app/branches*': (r: HttpRequest) =>
            !r.hasHeader('Authorization', 'Bearer ghs_read')
                ? Http.response([], 404)
                : Http.response(Math.trunc(Number((r.data() as Bag).page)) === 1 ? Array.from({ length: 100 }, (_, i) => ({ name: `b${i + 1}` })) : [{ name: 'zzz' }]),
        'api.github.com/repos/someone/public-app': Http.response({ private: false, visibility: 'public' }),
        'api.github.com/repos/someone/public-app/branches*': Http.response([{ name: 'main' }, { name: 'dev' }]),
        'api.github.com/repos/operator/private-app': Http.response({ private: true, visibility: 'private' }),
        'api.github.com/repos/operator/private-app/branches*': Http.response([{ name: 'leak' }]),
        'api.github.com/repos/operator/odd-app': Http.response(''),
        'api.github.com/repos/operator/odd-app/branches*': Http.response([{ name: 'leak' }]),
    });
    const branches = async (repo: string) => (await actingAs(owner).getJson(workspaceUrl(workspace, `/github/repositories/${repo}/branches`))).assertOk().json('branches') as string[];

    const secret = await branches('acme/secret-app');
    expect(secret).toHaveLength(101);
    expect(secret).toContain('b1');
    expect(secret).toContain('zzz');
    expect(await branches('someone/public-app')).toEqual(['main', 'dev']);
    expect(await branches('operator/private-app')).toEqual([]);
    expect(await branches('operator/odd-app')).toEqual([]);

    Http.assertSent((r: HttpRequest) => r.url().includes('someone/public-app/branches') && r.hasHeader('Authorization', 'Bearer ghp_operator'));
    Http.assertNotSent((r: HttpRequest) => r.url().includes('private-app/branches') || r.url().includes('odd-app/branches'));
    (await actingAs(owner).getJson(workspaceUrl(workspace, '/github/repositories/acme/../branches'))).assertNotFound();
});
