/** tests/Feature/Integrations/OpenBaoPathsTest.php */
import { randomUUID } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { db, inTransaction } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Sleep } from '@/server/laravel/sleep';
import { Log } from '@/server/log';
import { Scopes } from '@/server/mcp/Scopes';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { SecretReferences } from '@/server/support/Integrations/OpenBao/SecretReferences';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, pestTest } from '@tests/harness';
import { FakeOpenBao } from '@tests/Support/FakeOpenBao';

type Bag = Record<string, unknown>;

beforeEach(() => {
    Sleep.fake();
    config({
        'serveros.coming_soon': false,
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
        'services.github.token': null,
    });

    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(): Promise<string[]> {
                return ['93.184.215.14'];
            }
        })(),
    );
});

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

/** An OpenBao holding secrets inside and outside secret/apps, and the gateway. */
function pathsBao(): FakeOpenBao {
    const bao = FakeOpenBao.install();
    bao.secrets = {
        'secret/data/apps/shop': { DB_PASSWORD: 'value-the-panel-never-sees' },
        'secret/data/infra/root': { KEY: 'value-the-panel-never-sees' },
    };
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        'api.github.com/repos/acme/shop/commits/*': Http.response({ sha: 'c'.repeat(40) }),
    });

    return bao;
}

async function pathsAccount(workspace: Workspace, paths: string[] = [], mount = 'secret', kv = 2): Promise<Integration> {
    const credentials = { url: 'https://bao.example.com:8200', secret: FakeOpenBao.TOKEN, mount, namespace: '' };

    return Integration.query().create({
        workspace_id: workspace.id,
        provider: 'openbao',
        label: 'bao.example.com',
        fingerprint: Integration.fingerprintOf('openbao', credentials),
        credentials,
        meta: { address: credentials.url, mount, kv, auth: 'token' },
        settings: paths.length === 0 ? null : { paths },
        status: Integration.CONNECTED,
    });
}

/** A machine that takes secrets, with the app shop deployed from `env`. */
async function pathsApp(workspace: Workspace, env: Record<string, string> = {}): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({ uid: randomUUID(), last_seen_at: now(), daemon_version: '0.2.0', deploy_secrets: true, facts: { docker_version: '27.1' }, inventory: { services: [] } })
        .save();
    await DaemonJob.query().create({
        id: randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        command: {
            job: {
                type: 'deploy',
                service: 'shop',
                repo: 'https://github.com/acme/shop',
                commit: 'c'.repeat(40),
                dockerfile: 'Dockerfile',
                port: 3000,
                env: { PORT: '3000', ...env },
                domains: [],
            },
        },
    });

    return machine;
}

/** The deploy jobs the gateway was handed. */
function pathsSent(): Bag[] {
    return Http.recorded()
        .map(([request]) => request)
        .filter((request) => request.url().endsWith('/commands'))
        .map((request) => JSON.parse(request.body()).command.job as Bag);
}

const pathsUrl = (workspace: Workspace, account: Integration): string => workspace.url('/integrations/' + account.id + '/openbao-paths');

pestTest(
    'an allowed path matches whole segments, case by case, and data/ the way references read it',
    {
        inside: [['secret/apps'], 'secret/apps/shop', true],
        deeper: [['secret/apps'], 'secret/apps/shop/db', true],
        'the path itself': [['secret/apps/shop'], 'secret/apps/shop', true],
        'a longer name is not inside': [['secret/app'], 'secret/apps-other/x', false],
        'a sibling': [['secret/apps'], 'secret/infra/root', false],
        case: [['secret/apps'], 'secret/Apps/shop', false],
        'the whole mount': [['secret'], 'secret/infra/root', true],
        'data/ spelled out in the reference': [['secret/apps'], 'secret/data/apps/shop', true],
        'data/ spelled out in the path': [['secret/data/apps'], 'secret/apps/shop', true],
        'data/ spelled out does not widen it': [['secret/data/apps'], 'secret/infra/root', false],
        'version 1 has no data/': [['secret/apps'], 'secret/data/apps/shop', false, 1],
        'another mount': [['secret/apps'], 'other/apps/shop', false],
        'one of several': [['secret/infra/web', 'secret/apps'], 'secret/apps/shop', true],
        'no list allows any': [[], 'secret/infra/root', true],
    } as Record<string, [string[], string, boolean, number?]>,
    async (allowed, path, allows, kv = 2) => {
        const account = await pathsAccount(await WorkspaceFactory.new().create(), allowed, 'secret', kv);

        expect(SecretReferences.allows(account, path)).toBe(allows);
    },
);

test('allowed paths are saved without extra slashes, and . or .., wildcards or another mount are refused', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const account = await pathsAccount(workspace);
    const url = pathsUrl(workspace, account);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).put(url, { paths: ['/secret//apps/', 'secret/apps', '', 'secret/web'] })).assertSessionHasNoErrors();
    expect(SecretReferences.allowedPaths(await account.refresh())).toEqual(['secret/apps', 'secret/web']);
    expect(await ActivityLine.describe(await Activity.query().where('action', 'integration.openbao_paths').sole(), false)).toMatchObject({
        verb: 'changed the paths settings can point at in',
        after: 'to secret/apps, secret/web',
    });

    for (const bad of ['secret/apps/../infra', 'secret/./apps', 'secret/apps/*', 'other/apps', 'Secret/apps']) {
        (await actingAs(owner).put(url, { paths: [bad] })).assertSessionHasErrors('paths');
    }
    expect(SecretReferences.allowedPaths(await account.refresh())).toEqual(['secret/apps', 'secret/web']);

    // Emptied, any path is allowed again.
    (await actingAs(owner).put(url, { paths: [] })).assertSessionHasNoErrors();
    expect(SecretReferences.allowedPaths(await account.refresh())).toEqual([]);
});

test('only people who manage settings change the paths, and the account page shows them', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const account = await pathsAccount(workspace, ['secret/apps']);
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });

    (await actingAs(member).put(pathsUrl(workspace, account), { paths: [] })).assertForbidden();
    expect(SecretReferences.allowedPaths(await account.refresh())).toEqual(['secret/apps']);

    (await actingAs(await ownerOf(workspace)).withoutVite().get(workspace.url('/integrations/' + account.id))).assertInertia((page) =>
        page.where('openBaoPaths', { paths: ['secret/apps'], stale: [], mount: 'secret', kv: 2 }),
    );
});

test('a setting outside the allowed paths is refused as it is saved, in the dashboard and over MCP', async () => {
    pathsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await pathsAccount(workspace, ['secret/apps']);
    const machine = await pathsApp(workspace);
    const url = `${workspace.url()}/machines/${machine.id}/apps/shop/env`;
    const owner = await ownerOf(workspace);

    (await actingAs(owner).putJson(url, { set: { ROOT_KEY: 'bao://secret/infra/root#KEY' } }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ set: 'ROOT_KEY points at secret/infra/root, which bao.example.com doesn’t allow. It allows secret/apps.' });
    (await actingAs(owner).putJson(url, { dotenv: 'ROOT_KEY=bao://secret/apps-other/x#KEY\n' })).assertUnprocessable().assertJsonValidationErrors('set');

    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });
    const mcp = await mcpCall(workspace, await mcpKey(workspace, member, [Scopes.READ, Scopes.WRITE]), 'update_app_settings', {
        machine: 'web-1',
        app: 'shop',
        set: { ROOT_KEY: 'bao://secret/infra/root#KEY' },
    });
    expect(mcp.error).toBe(true);
    expect(mcp.text).toContain('ROOT_KEY points at secret/infra/root');

    expect(await DaemonJob.query().where('state', '!=', 'succeeded').exists()).toBe(false);
    expect(pathsSent()).toEqual([]);

    // One inside is saved and deployed.
    (await actingAs(owner).putJson(url, { set: { DB_PASSWORD: 'bao://secret/apps/shop#DB_PASSWORD' } })).assertAccepted();
    expect(pathsSent()).toHaveLength(1);
});

test('a setting saved before the list was narrowed is refused as it is deployed, before any token is minted, with no value in the message', async () => {
    const bao = pathsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await pathsAccount(workspace);
    const machine = await pathsApp(workspace, { ROOT_KEY: 'bao://secret/infra/root#KEY', DB_PASSWORD: 'bao://secret/apps/shop#DB_PASSWORD' });
    const spy = Log.spy();
    await account.forceFill({ settings: { paths: ['secret/apps'] } }).save();
    const owner = await ownerOf(workspace);
    const jobOf = async (state: string | null): Promise<Bag> => {
        const query = state === null ? DaemonJob.query() : DaemonJob.query().where('state', state);

        return { ...(((await query.sole()).command as Bag).job as Bag) };
    };

    await expect(DaemonJobQueue.make().deploy(machine, owner, await jobOf(null))).rejects.toThrow(
        'ROOT_KEY points at secret/infra/root, which bao.example.com doesn’t allow. It allows secret/apps.',
    );

    const refused = await DaemonJob.query().where('state', 'refused').sole();
    expect((refused.error as Bag).message).toBe(
        'ROOT_KEY points at secret/infra/root, which bao.example.com doesn’t allow. It allows secret/apps. Someone who can manage settings can change that in Integrations.',
    );
    expect(bao.calls).toEqual([]);
    expect(bao.wrapped).toEqual([]);
    expect(pathsSent()).toEqual([]);
    const kept = JSON.stringify([(await DaemonJob.query().get()).map((job) => job.toArray()), await Activity.query().pluck('meta'), spy.calls]);
    expect(kept).not.toContain('value-the-panel-never-sees');
    expect(kept).not.toContain('s.wrap');

    // With the list emptied, the same deploy goes, as it did before lists.
    await account.forceFill({ settings: { paths: [] } }).save();
    await DaemonJobQueue.make().deploy(machine, owner, await jobOf('succeeded'));
    expect(pathsSent()).toHaveLength(1);
    expect((pathsSent()[0].secrets as Bag).wraps).toHaveLength(2);
});

test('with no list, any path the sign-in can read is saved and deployed as before', async () => {
    const bao = pathsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await pathsAccount(workspace);
    const machine = await pathsApp(workspace);

    (await actingAs(await ownerOf(workspace)).putJson(`${workspace.url()}/machines/${machine.id}/apps/shop/env`, { set: { ROOT_KEY: 'bao://secret/infra/root#KEY' } })).assertAccepted();

    expect(pathsSent()).toHaveLength(1);
    expect(bao.called()).toEqual(['GET secret/metadata/infra/root', 'GET secret/data/infra/root']);
});

pestTest(
    'on a version 2 mount a path is saved without data/, so both spellings are one entry',
    {
        'with and without data/': [['secret/apps', 'secret/data/apps', 'secret/data/apps/'], ['secret/apps'], 'secret/apps/shop', 'secret/web/shop'],
        'the secret named data': [['secret/data', 'secret/data/data'], ['secret/data'], 'secret/data/data/x', 'secret/data/x'],
        'a secret whose name starts with data/': [['secret/data/data/x'], ['secret/data/data/x'], 'secret/data/data/x/y', 'secret/data/x'],
        'the whole mount': [['secret'], ['secret'], 'secret/web/shop', 'other/web/shop'],
        'version 1 keeps data/ as typed': [['secret/apps', 'secret/data/apps'], ['secret/apps', 'secret/data/apps'], 'secret/data/apps/shop', 'secret/web/shop', 1],
    } as Record<string, [string[], string[], string, string, number?]>,
    async (typed, saved, inside, outside, kv = 2) => {
        const workspace = await WorkspaceFactory.new().create();
        const account = await pathsAccount(workspace, [], 'secret', kv);

        (await actingAs(await ownerOf(workspace)).put(pathsUrl(workspace, account), { paths: typed })).assertSessionHasNoErrors();

        // What the saved path allows is what it allowed as typed.
        await account.refresh();
        expect(SecretReferences.allowedPaths(account)).toEqual(saved);
        expect(SecretReferences.allows(account, inside)).toBe(true);
        expect(SecretReferences.allows(account, outside)).toBe(false);
    },
);

test('paths saved before the mount was changed allow nothing, are marked, and do not stop the list being saved', async () => {
    pathsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await pathsAccount(workspace, ['secret/apps']);
    await account.forceFill({ meta: { ...(account.meta ?? {}), mount: 'kv' } }).save();
    const url = pathsUrl(workspace, account);
    const owner = await ownerOf(workspace);

    expect(SecretReferences.stalePaths(account)).toEqual(['secret/apps']);
    expect(SecretReferences.allows(account, 'kv/apps/shop')).toBe(false);
    (await actingAs(owner).withoutVite().get(workspace.url('/integrations/' + account.id))).assertInertia((page) =>
        page.where('openBaoPaths', { paths: ['secret/apps'], stale: ['secret/apps'], mount: 'kv', kv: 2 }),
    );

    // Saved as the dialog sends it back, with a new path in the new mount.
    (await actingAs(owner).put(url, { paths: ['secret/apps', 'kv/apps'] })).assertSessionHasNoErrors();
    expect(SecretReferences.allowedPaths(await account.refresh())).toEqual(['secret/apps', 'kv/apps']);
    expect(SecretReferences.allows(account, 'kv/apps/shop')).toBe(true);

    // A new path outside the mount is still refused.
    (await actingAs(owner).put(url, { paths: ['secret/apps', 'secret/web'] })).assertSessionHasErrors('paths');
    expect(SecretReferences.allowedPaths(await account.refresh())).toEqual(['secret/apps', 'kv/apps']);

    // Taken out, it's gone.
    (await actingAs(owner).put(url, { paths: ['kv/apps'] })).assertSessionHasNoErrors();
    expect(SecretReferences.allowedPaths(await account.refresh())).toEqual(['kv/apps']);
    expect(SecretReferences.stalePaths(account)).toEqual([]);
});

test('with no OpenBao connected, a setting that starts with bao:// is saved and deployed as plain text', async () => {
    const bao = pathsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await pathsApp(workspace);

    (await actingAs(await ownerOf(workspace)).putJson(`${workspace.url()}/machines/${machine.id}/apps/shop/env`, { set: { NOTE: 'bao://not a reference' } })).assertAccepted();

    expect((pathsSent()[0].env as Bag).NOTE).toBe('bao://not a reference');
    expect(bao.calls).toEqual([]);
});

test('a reference in quotes is refused as it is saved', async () => {
    pathsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await pathsAccount(workspace);
    const machine = await pathsApp(workspace);

    (await actingAs(await ownerOf(workspace)).putJson(`${workspace.url()}/machines/${machine.id}/apps/shop/env`, { set: { DB_PASSWORD: '"bao://secret/apps/shop#DB_PASSWORD"' } }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ set: 'DB_PASSWORD has spaces or quotes around a secret reference. Take them out, so it reads like bao://secret/shop#DB_PASSWORD.' });
    expect(pathsSent()).toEqual([]);
});

test('saving the paths keeps what a secrets check wrote after the account was loaded', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const account = await pathsAccount(workspace, ['secret/apps']);
    const apps = { '1:shop': { machine: 1, service: 'shop', job: null, versions: { 'secret/apps/shop': 3 }, newer: { 'secret/apps/shop': 4 } } };

    // Right after the request loads the account, and outside the save's lock, a check notes a newer secret.
    const level = inTransaction();
    let written = false;
    Integration.retrieved(async (loaded: Integration) => {
        if (written || loaded.id !== account.id || inTransaction() !== level) return;
        written = true;
        await db()
            .updateTable('integrations')
            .set({ settings: JSON.stringify({ paths: ['secret/apps'], apps }) })
            .where('id', '=', account.id)
            .execute();
    });
    try {
        (await actingAs(await ownerOf(workspace)).put(workspace.url('/integrations/' + account.id + '/openbao-paths'), { paths: ['secret/apps', 'secret/web'] })).assertSessionHasNoErrors();
    } finally {
        Integration.flushEventListeners();
    }

    expect(written).toBe(true);
    expect((await account.refresh()).settings).toEqual({ paths: ['secret/apps', 'secret/web'], apps });
});

test('a reference to a path longer than machines take is refused as it is saved', async () => {
    pathsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await pathsAccount(workspace);
    const machine = await pathsApp(workspace);

    (
        await actingAs(await ownerOf(workspace)).putJson(`${workspace.url()}/machines/${machine.id}/apps/shop/env`, {
            set: { DB_PASSWORD: 'bao://secret/apps/' + 'p'.repeat(498) + '#DB_PASSWORD' },
        })
    )
        .assertUnprocessable()
        .assertJsonValidationErrors({ set: 'DB_PASSWORD points at a secret path longer than 507 characters, which machines can’t take. Use a shorter path.' });
    expect(pathsSent()).toEqual([]);
});
