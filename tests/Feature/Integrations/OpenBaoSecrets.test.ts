/** tests/Feature/Integrations/OpenBaoSecretsTest.php */
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { Plan } from '@/server/enums/Plan';
import { Http, type Request as HttpRequest } from '@/server/httpClient';
import { now, travel as travelMs } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { setLocale } from '@/server/laravel/translator';
import { Sleep } from '@/server/laravel/sleep';
import { Log, type LogSpy } from '@/server/log';
import { Activity } from '@/server/models/Activity';
import { AppRemote } from '@/server/models/AppRemote';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppDatabase } from '@/server/support/Deploys/AppDatabase';
import { AppNodes } from '@/server/support/Deploys/AppNodes';
import { BuildSettings } from '@/server/support/Deploys/BuildSettings';
import { DeployHooks } from '@/server/support/Deploys/DeployHooks';
import { DeployOnPush } from '@/server/support/Deploys/DeployOnPush';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { OpenBaoClient } from '@/server/support/Integrations/OpenBao/OpenBaoClient';
import { OpenBaoProvider } from '@/server/support/Integrations/OpenBao/OpenBaoProvider';
import { SecretReferences } from '@/server/support/Integrations/OpenBao/SecretReferences';
import { SecretRotation } from '@/server/support/Integrations/OpenBao/SecretRotation';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, freezeTime, pestTest, postJson, route, travel } from '@tests/harness';
import { FakeOpenBao } from '@tests/Support/FakeOpenBao';
import { Exceptions } from '@tests/Support/Socialite';

type Bag = Record<string, unknown>;

/** When the fake OpenBao's tokens run out: its creation_time, 2026-12-06T09:00:00.123456789Z, plus the 180 seconds asked for. */
const SECRETS_EXPIRE = 1796547780;

const APPROLE = { role_id: FakeOpenBao.ROLE_ID, secret: FakeOpenBao.SECRET_ID, auth_mount: 'approle' };

beforeEach(() => {
    Sleep.fake();
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });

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

/** A fake OpenBao holding one secret with a value that must never reach the panel, and the gateway. */
function secretsBao(): FakeOpenBao {
    const bao = FakeOpenBao.install();
    bao.secrets = { 'secret/data/shop': { DB_PASSWORD: 'value-the-panel-never-sees', stripe: 'sk_value-the-panel-never-sees' } };
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    return bao;
}

async function secretsAccount(workspace: Workspace, credentials: Record<string, string> = {}, mount = 'secret', kv = 2): Promise<Integration> {
    const all: Record<string, string> = { url: 'https://bao.example.com:8200', secret: FakeOpenBao.TOKEN, mount, namespace: '', ...credentials };

    return Integration.query().create({
        workspace_id: workspace.id,
        provider: 'openbao',
        label: 'bao.example.com',
        fingerprint: Integration.fingerprintOf('openbao', all),
        credentials: all,
        meta: { address: all.url, mount, kv, namespace: all.namespace === '' ? null : all.namespace, auth: all.role_id !== undefined ? 'approle' : 'token' },
        status: Integration.CONNECTED,
    });
}

/** A machine whose daemon said in its hello whether deploys can carry `secrets`. */
async function secretsMachine(workspace: Workspace, deploySecrets = true): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine.forceFill({ uid: randomUUID(), last_seen_at: now(), daemon_version: '0.2.0', deploy_secrets: deploySecrets }).save();

    return machine;
}

/** `more` is the rest of the job, like its build. */
async function secretsDeploy(machine: Machine, env: Record<string, string>, more: Bag = {}): Promise<DaemonJob> {
    const workspace = (await machine.related<Workspace>('workspace'))!;

    return DaemonJobQueue.make().deploy(machine, await ownerOf(workspace), {
        type: 'deploy',
        service: 'shop',
        repo: 'https://example.com/acme/shop.git',
        commit: 'a'.repeat(40),
        env,
        ...more,
    });
}

function commandRequests(): HttpRequest[] {
    return Http.recorded()
        .map(([request]) => request)
        .filter((request) => request.url().endsWith('/commands'));
}

/** The jobs the gateway was handed. */
function secretsSent(): Bag[] {
    return commandRequests().map((request) => JSON.parse(request.body()).command.job as Bag);
}

/** What each request to OpenBao was allowed to wait, as the HTTP client was handed it. */
const timeoutsOf = (bao: FakeOpenBao): (number | null)[] => bao.calls.map((call) => call.timeout);

const secretsOf = (job: Bag): Bag => job.secrets as Bag;

test('on a version 2 mount a reference with data/ in front is the secret as written, and one without it gets data/ added', async () => {
    const bao = secretsBao();
    bao.secrets = {
        'secret/data/x': { KEY: 'the-secret-x' },
        'secret/data/data/x': { KEY: 'the-secret-data-x' },
    };
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);

    // secret/x and secret/data/x are the secret x. Only secret/data/data/x reaches the secret named data/x.
    await secretsDeploy(machine, { A: 'bao://secret/x#KEY', B: 'bao://secret/data/x#KEY', C: 'bao://secret/data/data/x#KEY' });

    const [sent] = secretsSent();
    expect(bao.called()).toEqual(['GET secret/metadata/x', 'GET secret/data/x', 'GET secret/metadata/data/x', 'GET secret/data/data/x']);
    expect((secretsOf(sent).wraps as Bag[]).map((wrap) => wrap.env)).toEqual([{ A: 'KEY', B: 'KEY' }, { C: 'KEY' }]);
});

test('a setting that points at a secret is sent as a one-time token, and neither the value nor the token is kept', async () => {
    const bao = secretsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);

    const job = await secretsDeploy(machine, {
        APP_ENV: 'production',
        DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD',
        STRIPE_KEY: 'bao://secret/data/shop#stripe',
    });

    const [sent] = secretsSent();
    expect(sent.env).toEqual({ APP_ENV: 'production' });
    expect(sent.secrets).toStrictEqual({
        address: 'https://bao.example.com:8200',
        kv: 2,
        wraps: [{ token: 's.wrap-1', expires_at: SECRETS_EXPIRE, env: { DB_PASSWORD: 'DB_PASSWORD', STRIPE_KEY: 'stripe' } }],
    });
    // The secret's version, then one wrapped read for it, with the account's token.
    expect(bao.called()).toEqual(['GET secret/metadata/shop', 'GET secret/data/shop']);
    expect(bao.calls[1]).toMatchObject({ token: FakeOpenBao.TOKEN, wrap: String(SecretReferences.WRAP_TTL) });
    expect(bao.wrapped).toHaveLength(1);

    // The job keeps the references, as written. Nothing kept holds a token or a value.
    const kept = JSON.stringify([(await DaemonJob.query().get()).map((j) => j.toArray()), await Activity.query().pluck('meta')]);
    const fresh = (await job.fresh())!;
    expect(((fresh.command as Bag).job as Bag & { env: Bag }).env.DB_PASSWORD).toBe('bao://secret/shop#DB_PASSWORD');
    expect((fresh.command as Bag).job).not.toHaveProperty('secrets');
    expect(kept).not.toContain('s.wrap-1');
    expect(kept).not.toContain('value-the-panel-never-sees');
    // And no answer from OpenBao carried a value: every read was asked for wrapped.
    expect(bao.calls.filter((call) => call.path === 'secret/data/shop').map((call) => call.wrap)).toEqual([String(SecretReferences.WRAP_TTL)]);
});

test('every hand-off is in the activity log by app, machine and secret, and on the account’s page', async () => {
    secretsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);
    const provider = new OpenBaoProvider();

    expect(await provider.usage(account)).toEqual(['No app reads its settings from it yet. Point one at a secret, like bao://secret/shop#DB_PASSWORD.']);

    const job = await secretsDeploy(machine, { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD', STRIPE_KEY: 'bao://secret/shop#stripe' });

    const read = await Activity.query().where('action', 'secret.read').sole();
    expect(read.subject).toBe('shop');
    expect(read.machine_id).toBe(machine.id);
    expect(read.user_id).toBe((await ownerOf(workspace)).id);
    expect(read.meta).toMatchObject({ integration: account.id, account: 'bao.example.com', secrets: ['secret/shop'], settings: ['DB_PASSWORD', 'STRIPE_KEY'], job: job.id });
    expect(ActivityLine.describe(read, true)).toMatchObject({
        verb: 'sent one-time tokens for secrets to',
        subject: 'shop',
        after: 'DB_PASSWORD, STRIPE_KEY from secret/shop (OpenBao at bao.example.com)',
    });
    const usage = await provider.usage(account);
    expect(usage[0]).toBe('1 app read its settings from it in the last 30 days.');
    expect(usage[1].startsWith('Last: shop on web-1, ')).toBe(true);
});

test('the account’s page counts apps by machine and name, with an app’s copies on other machines as that app', async () => {
    secretsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await secretsAccount(workspace);
    const env = { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' };
    const web = await secretsMachine(workspace);
    const other = await secretsMachine(workspace);
    await other.forceFill({ name: 'web-2' }).save();

    // Two apps that are both called shop, on two machines.
    await secretsDeploy(web, env);
    await secretsDeploy(other, env);
    expect((await new OpenBaoProvider().usage(account))[0]).toBe('2 apps read their settings from it in the last 30 days.');

    // The first one's copies on a third machine are still that app.
    const node = await secretsMachine(workspace);
    await node.forceFill({ name: 'web-3' }).save();
    await AppRemote.query().create({ machine_id: web.id, service: 'shop', node_machine_id: node.id });
    await DaemonJobQueue.make().deploy(
        node,
        await ownerOf(workspace),
        { type: 'deploy', service: 'shop', repo: 'https://example.com/acme/shop.git', commit: 'a'.repeat(40), env },
        { trigger: AppNodes.TRIGGER },
    );

    expect(await Activity.query().where('action', 'secret.read').count()).toBe(3);
    const usage = await new OpenBaoProvider().usage(account);
    expect(usage).toHaveLength(2);
    expect(usage[0]).toBe('2 apps read their settings from it in the last 30 days.');
    expect(usage[1].startsWith('Last: shop on web-3, ')).toBe(true);
});

test('a read says what started the deploy: a push held until the one before it finished, a deploy hook, or a retry that keeps the cause', async () => {
    secretsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);
    const queue = DaemonJobQueue.make();
    const env = { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' };
    const owner = await ownerOf(workspace);

    // A push deploy runs as whoever turned deploying on push on, so the person alone doesn't say why.
    const first = await secretsDeploy(machine, env, { commit: 'b'.repeat(40) });
    await machine.forceFill({ app_settings: { shop: { deploy_on_push: true } } }).save();
    // As GitLab's webhook asks, with its own test for the repository: the deploy before it is still running, so it waits.
    expect(await DeployOnPush.handle([workspace.id], 'acme/shop', 'main', 'c'.repeat(40), (url: string | null) => url === 'https://example.com/acme/shop.git')).toEqual({ started: 1, skipped: 0 });
    const held = await DaemonJob.query().where('held', true).sole();
    expect(await Activity.query().where('action', 'secret.read').count()).toBe(1);
    await first.forceFill({ state: 'succeeded', finished_at: now() }).save();
    await queue.release(await held.refresh());
    await (await held.refresh()).forceFill({ state: 'succeeded', finished_at: now() }).save();
    // What DeployHooks asks for a push GitLab sent to the app's deploy hook.
    expect((await DeployOnPush.deployCommit((await machine.fresh())!, 'shop', 'd'.repeat(40), 'main', DeployHooks.GENERIC + ':gitlab')).started).toBe(true);
    expect((await queue.retry(await held.refresh(), owner)).trigger).toBe('push');

    const reads = await Activity.query().where('action', 'secret.read').orderBy('id').get();
    expect(reads).toHaveLength(4);
    expect(reads.every((read) => read.user_id === owner.id)).toBe(true);
    const pick = (meta: Bag): Bag => Object.fromEntries(Object.entries(meta).filter(([key]) => ['trigger', 'held', 'retry'].includes(key)));
    expect(reads.map((read) => pick(read.meta as Bag))).toEqual([{}, { held: true, trigger: 'push' }, { trigger: 'hook:gitlab' }, { retry: true, trigger: 'push' }]);
    expect(reads.map((read) => ActivityLine.describe(read, true).after)).toEqual([
        'DB_PASSWORD from secret/shop (OpenBao at bao.example.com)',
        'DB_PASSWORD from secret/shop (OpenBao at bao.example.com), after a push to its repository, once the deploy before it finished',
        'DB_PASSWORD from secret/shop (OpenBao at bao.example.com), from a GitLab push to its deploy hook',
        'DB_PASSWORD from secret/shop (OpenBao at bao.example.com), for a deploy sent again, after a push to its repository',
    ]);
    // The deploy's own line says the same, from the same words.
    const deploys = await Activity.query().where('action', 'service.deploy').orderBy('id').get();
    expect(deploys.map((deploy) => ActivityLine.describe(deploy, true).after)).toEqual([null, 'after a push to its repository', 'from a GitLab push to its deploy hook', 'after a push to its repository']);
});

test('the hand-off is newer than the deploy’s own line, sent now, again or by a retry', async () => {
    secretsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);
    const env = { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' };

    const job = await secretsDeploy(machine, env);
    await DaemonJobQueue.make().retry(await job.refresh(), await ownerOf(workspace));
    // Sent once a transaction commits, as a request's own deploys are.
    await DaemonJobQueue.afterCommit(() => secretsDeploy(machine, env));

    const actions = await Activity.query().whereIn('action', ['service.deploy', 'secret.read']).orderBy('id').pluck('action');
    expect(actions).toEqual(['service.deploy', 'secret.read', 'service.deploy', 'secret.read', 'service.deploy', 'secret.read']);
});

test('a line names a few settings and secrets, then how many more, in the log and in its export', async () => {
    const names = Array.from({ length: 12 }, (_, n) => `SETTING_${n + 1}`);
    const read = new Activity().forceFill({ action: 'secret.read', subject: 'shop', meta: { account: 'bao.example.com', secrets: ['secret/a', 'secret/b'], settings: names } });
    const few = new Activity().forceFill({ action: 'secret.read', subject: 'shop', meta: { secrets: ['secret/a'], settings: names.slice(0, 5) } });
    const token = (action: string, meta: Bag = {}) => new Activity().forceFill({ action, subject: 'shop', meta: { host: 'bao.example.com', settings: names, ...meta } });

    expect(ActivityLine.describe(read, true).after).toBe('SETTING_1, SETTING_2, SETTING_3, SETTING_4, SETTING_5 and 7 more from secret/a, secret/b (OpenBao at bao.example.com)');
    expect(ActivityLine.describe(few, true).after).toBe('SETTING_1, SETTING_2, SETTING_3, SETTING_4, SETTING_5 from secret/a');
    for (const entry of [token('secret.token_used'), token('secret.token_invalid'), token('secret.token_mismatch', { path: 'secret/data/shop', reason: 'other_path' })]) {
        expect(ActivityLine.describe(entry, true).after).toMatch(/^\(SETTING_1, SETTING_2, SETTING_3, SETTING_4, SETTING_5 and 7 more from OpenBao at bao\.example\.com\): /);
    }

    setLocale('de');
    expect(ActivityLine.describe(read, true).after).toContain('SETTING_5 und 7 weitere');
});

test('a held push released by someone else’s cancel is recorded apart from that request', async () => {
    secretsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);
    await machine.forceFill({ app_settings: { shop: { deploy_on_push: true } } }).save();
    const owner = await ownerOf(workspace);
    const first = await secretsDeploy(machine, { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' }, { commit: 'b'.repeat(40) });
    await DeployOnPush.handle([workspace.id], 'acme/shop', 'main', 'c'.repeat(40), (url: string | null) => url === 'https://example.com/acme/shop.git');
    const held = await DaemonJob.query().where('held', true).sole();
    await Activity.query().where('action', 'secret.read').delete();

    // The push runs as the workspace owner, who cancels the deploy before it from their browser.
    actingAs(owner);
    (await postJson(route('workspace.machines.jobs.abandon', [workspace, machine, first]), {}, { 'User-Agent': 'Owner browser' })).assertOk();

    const read = await Activity.query().where('action', 'secret.read').sole();
    expect((await held.refresh()).held).toBe(false);
    expect(read.user_id).toBe(owner.id);
    expect(read.meta).toMatchObject({ held: true, trigger: 'push', job: held.id });
    for (const key of ['via', 'client', 'call']) expect(read.meta).not.toHaveProperty(key);
    expect(read.source).toBe('system');
    expect([read.ip, read.user_agent, read.request_id]).toEqual([null, null, null]);
    expect(read.impersonation_session_id).toBeNull();
});

pestTest(
    'a read for a copy on another machine, an import or another trigger says so',
    {
        'a copy': [AppNodes.TRIGGER, 'as a copy kept in step with its app'],
        'an import': ['import:12', 'while moving it from another panel'],
        'a push': [DeployOnPush.TRIGGER, 'after a push to its repository'],
        'a deploy hook': [DeployHooks.GENERIC, 'from its deploy hook'],
        'anything else': ['something_new', 'after something new'],
    } as Record<string, [string, string]>,
    (trigger, cause) => {
        const read = new Activity().forceFill({
            action: 'secret.read',
            subject: 'shop',
            meta: { account: 'bao.example.com', secrets: ['secret/shop'], settings: ['DB_PASSWORD'], trigger },
        });

        expect(ActivityLine.describe(read, true).after).toBe('DB_PASSWORD from secret/shop (OpenBao at bao.example.com), ' + cause);
    },
);

/** Marks a deploy succeeded and hands it to SecretRotation, as the gateway does when its report lands. */
async function secretsSucceeded(job: DaemonJob): Promise<DaemonJob> {
    await job.forceFill({ state: 'succeeded', finished_at: now() }).save();
    await SecretRotation.deployed(job);

    return job;
}

const appsOf = async (account: Integration): Promise<Record<string, Bag>> => (await account.refresh()).setting('apps') as Record<string, Bag>;

test('a deploy notes each secret’s version, and the app keeps the ones its live deploy read', async () => {
    const bao = secretsBao();
    bao.versions = { 'secret/metadata/shop': 3 };
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);
    const deploy = async () => secretsSucceeded(await secretsDeploy(machine, { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' }));

    const first = await deploy();
    expect(((await Activity.query().where('action', 'secret.read').sole()).meta as Bag).versions).toEqual({ 'secret/shop': 3 });
    expect(await appsOf(account)).toEqual({ [machine.id + ':shop']: { machine: machine.id, service: 'shop', job: first.id, versions: { 'secret/shop': 3 }, newer: {} } });
    // Only version numbers were asked for: no read of the secret without a wrap.
    expect([...new Set(bao.calls.filter((call) => call.path === 'secret/data/shop').map((call) => call.wrap))]).toEqual([String(SecretReferences.WRAP_TTL)]);

    // A new version in OpenBao, deployed: the app runs with that one now.
    bao.versions['secret/metadata/shop'] = 4;
    const second = await deploy();
    expect((await appsOf(account))[machine.id + ':shop']).toMatchObject({ job: second.id, versions: { 'secret/shop': 4 } });
});

test('the scheduled check reads metadata once per shared path, revokes its login and reports only new changes', async () => {
    const bao = secretsBao();
    const path = 'secret/metadata/shop';
    bao.versions[path] = 3;
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await secretsAccount(workspace, APPROLE);
    const machine = await secretsMachine(workspace);
    const env = { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' };
    await secretsSucceeded(await secretsDeploy(machine, env));
    await secretsSucceeded(await secretsDeploy(machine, env, { service: 'api' }));
    expect(Http.recorded().some(([r]) => r.url().endsWith('/secret/data/shop?version=3'))).toBe(true);

    bao.versions[path] = 4;
    bao.calls = [];
    await artisan('secrets:check').expectsOutput('checked 1 OpenBao accounts, 2 apps with a newer secret').assertSuccessful();
    expect(bao.called()).toEqual(['POST auth/approle/login', 'GET secret/metadata/shop', 'POST auth/token/revoke-self']);
    expect(await SecretRotation.check(await account.refresh())).toBe(2);
    expect(await Activity.query().where('action', 'secret.changed').count()).toBe(2);
    expect((await new OpenBaoProvider().usage(account)).join(' ')).toContain('shop on web-1 was deployed with an older version of secret/shop');
    await secretsSucceeded(await secretsDeploy(machine, env));
    expect(await SecretRotation.waiting(await account.refresh())).toEqual([{ service: 'api', machine: 'web-1', secrets: ['secret/shop'] }]);
});

test('a recreated secret starts at version one and a deleted version cannot be deployed', async () => {
    const bao = secretsBao();
    const path = 'secret/metadata/shop';
    bao.versions[path] = 3;
    bao.created[path] = '2026-01-01T10:00:00Z';
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);
    const env = { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' };
    await secretsSucceeded(await secretsDeploy(machine, env));

    const check = async () => SecretRotation.check(await account.refresh());
    bao.versions[path] = 1;
    expect(await check()).toBe(0);
    bao.created[path] = '2026-02-01T10:00:00Z';
    expect(await check()).toBe(1);
    bao.destroyed = [path];
    expect(await check()).toBe(0);
    expect(await check()).toBe(0);
    expect(((await Activity.query().where('action', 'secret.unreadable').sole()).meta as Bag).reason).toBe('destroyed');
    await expect(secretsDeploy(machine, env)).rejects.toThrow('was deleted or destroyed');
    expect(bao.wrapped).toHaveLength(1);
    bao.destroyed = [];
    delete bao.versions[path];
    expect(await check()).toBe(0);
    expect((await appsOf(account))[machine.id + ':shop'].gone).toEqual({ 'secret/shop': { version: 0, reason: 'missing' } });
});

test('inaccessible metadata leaves a pending change intact and reports the gap only once a day', async () => {
    const bao = secretsBao();
    const path = 'secret/metadata/shop';
    bao.versions[path] = 3;
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);
    await secretsSucceeded(await secretsDeploy(machine, { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' }));
    bao.versions[path] = 4;
    expect(await SecretRotation.check(await account.refresh())).toBe(1);
    bao.unreadable = [path];
    expect(await SecretRotation.check(await account.refresh())).toBe(1);
    expect(await SecretRotation.check(await account.refresh())).toBe(1);
    expect(await Activity.query().where('action', 'secret.unchecked').count()).toBe(1);
    expect((await appsOf(account))[machine.id + ':shop'].newer).toEqual({ 'secret/shop': 4 });
});

const shopDeployed = async (machine: Machine, env: Record<string, string> = { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' }) => secretsSucceeded(await secretsDeploy(machine, env));
const secretsCheck = async () => artisan('secrets:check').assertSuccessful();
const saidOf = async (action: string) => (await Activity.query().where('action', action).orderBy('id').get()).map((entry) => entry.meta as Bag);

test('an account still at an http address is said as unchecked once two checks in a row couldn’t ask', async () => {
    const bao = secretsBao();
    bao.versions = { 'secret/metadata/shop': 3 };
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await secretsAccount(workspace);
    await shopDeployed(await secretsMachine(workspace));
    await account.forceFill({ credentials: { ...account.credentials, url: 'http://bao.example.com:8200' }, meta: { ...account.meta, address: 'http://bao.example.com:8200' } }).save();
    bao.calls = [];

    await secretsCheck();
    expect(await saidOf('secret.unchecked')).toEqual([]);
    await secretsCheck();
    expect(await saidOf('secret.unchecked')).toEqual([expect.objectContaining({ secrets: ['secret/shop'], http: true })]);
    expect(bao.calls).toEqual([]);
});

test.each([
    // The same moment written another way is the same secret, though the text differs.
    ['the same moment, another offset', '2026-12-01T10:00:00Z', '2026-12-01T11:00:00+01:00', false],
    ['the same moment, more fractional digits', '2026-12-01T10:00:00.5Z', '2026-12-01T10:00:00.500000000Z', false],
    // Made again later, though as text it sorts first.
    ['made again later, sorting first as text', '2026-12-01T10:00:00.9+01:00', '2026-12-01T09:30:00.1Z', true],
    ['made again within the same millisecond', '2026-12-01T10:00:00.000100Z', '2026-12-01T10:00:00.000200Z', true],
])('creation times are compared as times, not as text: %s', async (_, kept, made, changed) => {
    const bao = secretsBao();
    bao.versions = { 'secret/metadata/shop': 5 };
    bao.created = { 'secret/metadata/shop': kept };
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await secretsAccount(workspace);
    await shopDeployed(await secretsMachine(workspace));

    bao.versions['secret/metadata/shop'] = changed ? 1 : 5;
    bao.created['secret/metadata/shop'] = made;
    await secretsCheck();

    expect(await Activity.query().where('action', 'secret.changed').exists()).toBe(changed);
    expect((await SecretRotation.waiting(await account.refresh())).length > 0).toBe(changed);
});

const SHOP = 'secret/metadata/shop';
const DELETED = 'Its newest version was deleted, so deploying it again fails until there is one to read.';
const DESTROYED = 'Its newest version was destroyed, so deploying it again fails until there is a newer one.';
const MISSING = 'The secret no longer exists, so deploying it again fails until it’s made again.';

test.each<[string, (bao: FakeOpenBao) => void, string, string]>([
    ['deleted', (bao) => void (bao.deleted = { [SHOP]: '2026-12-01T10:00:00Z' }), 'deleted', DELETED],
    ['destroyed', (bao) => void (bao.destroyed = [SHOP]), 'destroyed', DESTROYED],
    ['deleted, then destroyed', (bao) => void ([bao.deleted, bao.destroyed] = [{ [SHOP]: '2026-12-01T10:00:00Z' }, [SHOP]]), 'destroyed', DESTROYED],
    ['no such secret', (bao) => void (bao.versions = {}), 'missing', MISSING],
    ['metadata with no version', (bao) => void (bao.versions = { [SHOP]: 0 }), 'missing', MISSING],
])('a secret whose newest version can’t be read is said once, saying why, not as a change, and watched again once it can: %s', async (_, remove, reason, why) => {
    const bao = secretsBao();
    bao.versions = { [SHOP]: 3 };
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);
    await shopDeployed(machine);

    remove(bao);
    await secretsCheck();
    await secretsCheck();
    const said = await Activity.query().where('action', 'secret.unreadable').sole();
    expect(said.meta).toMatchObject({ secrets: ['secret/shop'], reason });
    expect(ActivityLine.describe(said, true)).toMatchObject({ verb: 'noticed a secret can’t be read in OpenBao for', after: '(secret/shop). ' + why, tone: 'warn' });
    expect(await saidOf('secret.changed')).toEqual([]);
    expect(await SecretRotation.waiting(await account.refresh())).toEqual([]);

    // Readable again: nothing left to say about it.
    [bao.versions, bao.deleted, bao.destroyed] = [{ [SHOP]: 3 }, {}, []];
    await secretsCheck();
    expect((await appsOf(account))[machine.id + ':shop']).not.toHaveProperty('gone');
    expect(await Activity.query().whereIn('action', ['secret.unreadable', 'secret.changed']).count()).toBe(1);
});

test('an entry from before it said why reads as a deleted version', async () => {
    const said = new Activity().forceFill({ action: 'secret.unreadable', subject: 'shop', meta: { account: 'bao.example.com', secrets: ['secret/shop'] } });

    expect(ActivityLine.describe(said, true).after).toBe('(secret/shop). ' + DELETED);
});

/** An app that reads two secrets, deployed. */
async function twoSecretsApp(): Promise<FakeOpenBao> {
    const bao = secretsBao();
    bao.secrets['secret/data/mail'] = { KEY: 'value-the-panel-never-sees' };
    bao.versions = { [SHOP]: 3, 'secret/metadata/mail': 2 };
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);
    await shopDeployed(await secretsMachine(workspace), { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD', MAIL_KEY: 'bao://secret/mail#KEY' });

    return bao;
}

test('secrets of one app that can’t be read for different reasons get an entry for each reason', async () => {
    const bao = await twoSecretsApp();
    bao.destroyed = [SHOP];
    delete bao.versions['secret/metadata/mail'];
    await secretsCheck();

    expect((await saidOf('secret.unreadable')).map((meta) => [meta.reason, meta.secrets])).toEqual([['destroyed', ['secret/shop']], ['missing', ['secret/mail']]]);
});

test('a version said as deleted that is then destroyed gets a second entry, saying so, and nothing more after that', async () => {
    const [bao, , account, machine] = await rotatingApp();
    const reasons = async () => (await saidOf('secret.unreadable')).map((meta) => meta.reason);

    bao.deleted = { [SHOP]: '2026-12-01T10:00:00Z' };
    await secretsCheck();
    expect(await reasons()).toEqual(['deleted']);

    // The same version 3, now destroyed.
    bao.destroyed = [SHOP];
    await secretsCheck();
    await secretsCheck();
    expect(await reasons()).toEqual(['deleted', 'destroyed']);
    expect((await appsOf(account))[machine.id + ':shop'].gone).toEqual({ 'secret/shop': { version: 3, reason: 'destroyed' } });
});

test('a version kept as unreadable before the reason was kept takes the reason without a second entry, and a new version is said', async () => {
    const [bao, , account, machine] = await rotatingApp();
    // What an earlier release kept: the version only, said already.
    const key = machine.id + ':shop';
    const apps = await appsOf(account);
    await account.forceFill({ settings: { ...account.settings, apps: { ...apps, [key]: { ...apps[key], gone: { 'secret/shop': 3 } } } } }).save();

    bao.destroyed = [SHOP];
    await secretsCheck();
    expect(await saidOf('secret.unreadable')).toEqual([]);
    expect((await appsOf(account))[key].gone).toEqual({ 'secret/shop': { version: 3, reason: 'destroyed' } });

    bao.versions[SHOP] = 4;
    await secretsCheck();
    expect(await saidOf('secret.unreadable')).toEqual([expect.objectContaining({ secrets: ['secret/shop'], reason: 'destroyed' })]);
});

test('a secret.unchecked waits for two checks in a row that couldn’t read the secret, and a read in between starts over', async () => {
    const [bao] = await rotatingApp();
    const said = async () => (await saidOf('secret.unchecked')).length;

    // One request that timed out says nothing.
    bao.hanging = [SHOP];
    await secretsCheck();
    expect(await said()).toBe(0);

    // A read in between starts over, so the next miss is a first one again.
    bao.hanging = [];
    await secretsCheck();
    bao.hanging = [SHOP];
    await secretsCheck();
    expect(await said()).toBe(0);

    // Two in a row say it, still once a day.
    await secretsCheck();
    await secretsCheck();
    expect((await saidOf('secret.unchecked')).map((meta) => meta.secrets)).toEqual([['secret/shop']]);
});

test('a secret.unchecked that can’t be written doesn’t stop the check, and the next check says it', async () => {
    const [bao] = await rotatingApp();
    bao.unreadable = [SHOP];
    await secretsCheck();

    // Writing it fails, like a database that went away.
    Exceptions.fake();
    Activity.creating((activity) => {
        if (activity.action === 'secret.unchecked') throw new Error('Server has gone away.');
    });
    try {
        await secretsCheck();
    } finally {
        Activity.flushEventListeners();
    }
    expect(await saidOf('secret.unchecked')).toEqual([]);

    await secretsCheck();
    expect((await saidOf('secret.unchecked')).map((meta) => meta.secrets)).toEqual([['secret/shop']]);
});

test('a check that missed a secret never undoes the read of a check that started later and was applied before it finished', async () => {
    const bao = await twoSecretsApp();

    // The first check can't read shop and sees mail changed. Once it's applied, while it writes its entries, a second
    // check starts, reads shop and is applied.
    bao.unreadable = [SHOP];
    bao.versions['secret/metadata/mail'] = 3;
    let second = false;
    Activity.created(async (activity) => {
        if (activity.action === 'secret.changed' && !second) {
            second = true;
            bao.unreadable = [];
            await secretsCheck();
        }
    });
    try {
        await secretsCheck();
    } finally {
        Activity.flushEventListeners();
    }
    expect(second).toBe(true);

    // That read started over, so the next miss is a first one and says nothing.
    bao.unreadable = [SHOP];
    await secretsCheck();
    expect(await saidOf('secret.unchecked')).toEqual([]);

    await secretsCheck();
    expect((await saidOf('secret.unchecked')).map((meta) => meta.secrets)).toEqual([['secret/shop']]);
});

/** A deployed app reading DB_PASSWORD from OpenBao at version 3, live. */
async function rotatingApp(): Promise<[FakeOpenBao, Workspace, Integration, Machine]> {
    const bao = secretsBao();
    bao.versions = { [SHOP]: 3 };
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);
    await shopDeployed(machine);

    return [bao, workspace, account, machine];
}

test('a deploy whose versions can’t be kept is still reported as finished, and the rest of the report runs', async () => {
    secretsBao().versions = { 'secret/metadata/shop': 3 };
    Exceptions.fake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);
    const job = await secretsDeploy(machine, { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' });

    // Keeping the versions fails, like a lock that timed out.
    Integration.retrieved(() => {
        throw new Error('Lock wait timeout exceeded.');
    });
    try {
        (
            await postJson(
                '/api/gateway/machines/' + machine.uid + '/ingest',
                {
                    envelopes: [
                        {
                            v: 1,
                            kind: 'job_update',
                            payload: { job_id: job.id, state: 'succeeded', result: { pre_deploy_snapshots: [{ service: 'shop', snapshot: 'snap-1' }] } },
                        },
                    ],
                },
                { 'X-Gateway-Secret': 'test-gateway-secret' },
            )
        ).assertOk();
    } finally {
        Integration.flushEventListeners();
    }

    Exceptions.assertReported(Error, (e) => e instanceof Error && e.message === 'Lock wait timeout exceeded.');
    expect((await job.refresh()).state).toBe('succeeded');
    expect((await machine.backups().where('daemon_job_id', job.id).sole()).snapshot).toBe('snap-1');
    expect((await account.refresh()).setting('apps')).toBeNull();
});

test('a secret named data/x is watched at its own metadata, not the one of the secret x', async () => {
    const bao = secretsBao();
    bao.secrets = { 'secret/data/x': { KEY: 'the-secret-x' }, 'secret/data/data/x': { KEY: 'the-secret-data-x' } };
    bao.versions = { 'secret/metadata/x': 1, 'secret/metadata/data/x': 7 };
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);
    await secretsSucceeded(await secretsDeploy(machine, { A: 'bao://secret/data/data/x#KEY' }));

    // Kept as it's written, so it reads back as the secret data/x and not x.
    expect((await appsOf(account))[machine.id + ':shop'].versions).toEqual({ 'secret/data/data/x': 7 });
});

test('a deploy that failed changes nothing, and a newer one without secrets takes the app off the list', async () => {
    const bao = secretsBao();
    bao.versions = { 'secret/metadata/shop': 3 };
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);
    const live = await secretsSucceeded(await secretsDeploy(machine, { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' }));

    const failed = await secretsDeploy(machine, { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' });
    await failed.forceFill({ state: 'failed', finished_at: now() }).save();
    await SecretRotation.deployed(failed);
    expect((await appsOf(account))[machine.id + ':shop'].job).toBe(live.id);

    await secretsSucceeded(await secretsDeploy(machine, { DB_PASSWORD: 'a-plain-value' }));

    expect(await appsOf(account)).toEqual({});
});

test('a newer deploy that reads from another OpenBao takes the app off the first one’s list', async () => {
    const bao = secretsBao();
    bao.secrets['kv/data/shop'] = { DB_PASSWORD: 'value-the-panel-never-sees' };
    bao.versions = { 'secret/metadata/shop': 3, 'kv/metadata/shop': 7 };
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const first = await secretsAccount(workspace);
    const second = await secretsAccount(workspace, {}, 'kv');
    const machine = await secretsMachine(workspace);
    let job: DaemonJob | null = null;
    for (const reference of ['bao://secret/shop#DB_PASSWORD', 'bao://kv/shop#DB_PASSWORD']) {
        job = await secretsSucceeded(await secretsDeploy(machine, { DB_PASSWORD: reference }));
    }

    expect(await appsOf(first)).toEqual({});
    expect((await appsOf(second))[machine.id + ':shop']).toMatchObject({ job: job!.id, versions: { 'kv/shop': 7 }, newer: {} });
});

test('a deploy checks every account under its lock', async () => {
    const bao = secretsBao();
    bao.versions = { 'secret/metadata/shop': 3 };
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await secretsAccount(workspace);
    await secretsAccount(workspace, {}, 'kv');
    const machine = await secretsMachine(workspace);
    // Each lock is one Integration.changeSettings() transaction (Laravel counts TransactionBeginning events).
    const locks = vi.spyOn(Integration, 'changeSettings');
    try {
        const plain = await secretsDeploy(machine, { APP_ENV: 'production' });
        await plain.forceFill({ state: 'succeeded', finished_at: now() }).save();
        locks.mockClear();
        await SecretRotation.deployed(plain);
        expect(locks).toHaveBeenCalledTimes(2);

        // A later plain deploy clears the entry.
        const live = await secretsDeploy(machine, { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' });
        await live.forceFill({ state: 'succeeded', finished_at: now() }).save();
        locks.mockClear();
        await SecretRotation.deployed(live);
        expect(locks).toHaveBeenCalledTimes(2);
        expect(await appsOf(account)).toHaveProperty([machine.id + ':shop']);
        locks.mockClear();
        await plain.forceFill({ finished_at: now().addSeconds(1) }).save();
        await SecretRotation.deployed(plain);
        expect(locks).toHaveBeenCalledTimes(2);
        expect(await appsOf(account)).toEqual({});
    } finally {
        locks.mockRestore();
    }
});

test('an older deploy that reports while a newer one is deciding which accounts to lock ends as if it had reported first', async () => {
    const bao = secretsBao();
    bao.versions = { 'secret/metadata/shop': 3 };
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);
    const older = await secretsDeploy(machine, { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' });
    await older.forceFill({ state: 'succeeded', finished_at: now() }).save();
    const newer = await secretsDeploy(machine, { DB_PASSWORD: 'a-plain-value' });
    await newer.forceFill({ state: 'succeeded', finished_at: now() }).save();

    // The older deploy's report lands right after the newer one read the accounts, before it skipped this one.
    let pending: DaemonJob | null = older;
    Integration.retrieved(async () => {
        if (pending !== null) {
            const job = pending;
            pending = null;
            await SecretRotation.deployed(job);
        }
    });
    try {
        await SecretRotation.deployed(newer);
    } finally {
        Integration.flushEventListeners();
    }

    expect((await appsOf(account)) ?? {}).toEqual({});
});

test('a deploy that is refused leaves no read in the activity log', async () => {
    secretsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);

    await expect(secretsDeploy(await secretsMachine(workspace), { API_KEY: 'bao://secret/missing#key' })).rejects.toThrow();

    expect(await Activity.query().where('action', 'secret.read').exists()).toBe(false);
});

test('a deploy may reach the machine even when the gateway never answers', async () => {
    const bao = FakeOpenBao.install();
    bao.secrets = { 'secret/data/shop': { DB_PASSWORD: 'value-the-panel-never-sees' } };
    bao.versions = { 'secret/metadata/shop': 3 };
    Http.fake({ '127.0.0.1:8090/*/control': Http.response({ ok: true }), '127.0.0.1:8090/*/commands': Http.failedConnection('cURL error 28: Operation timed out') });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);
    const job = await secretsDeploy(machine, { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' });
    expect(job.state).toBe('queued');
    expect(job.log?.join(' ')).toContain('gateway didn’t answer');
    expect((await Activity.query().where('action', 'secret.read').sole()).meta).toMatchObject({ unconfirmed: true });
    (await postJson('/api/gateway/machines/' + machine.uid + '/ingest', {
        envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state: 'succeeded' } }],
    }, { 'X-Gateway-Secret': 'test-gateway-secret' })).assertOk();
    expect((await job.refresh()).acknowledged_at).not.toBeNull();
    expect((await appsOf(account))[machine.id + ':shop'].versions).toEqual({ 'secret/shop': 3 });
});

test.each(['accepted', 'succeeded'])('a machine reporting %s before the gateway refuses the job keeps its read', async (state) => {
    const bao = FakeOpenBao.install();
    bao.secrets = { 'secret/data/shop': { DB_PASSWORD: 'value-the-panel-never-sees' } };
    bao.versions = { 'secret/metadata/shop': 3 };
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);
    Http.fake({
        '127.0.0.1:8090/*/control': Http.response({ ok: true }),
        '127.0.0.1:8090/*/commands': async (request: HttpRequest) => {
            const job = (request.data() as Bag).id;
            (await postJson('/api/gateway/machines/' + machine.uid + '/ingest', {
                envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job, state } }],
            }, { 'X-Gateway-Secret': 'test-gateway-secret' })).assertOk();
            return Http.response({ error: 'busy' }, 500);
        },
    });
    const job = await secretsDeploy(machine, { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' });
    expect(job.state).toBe(state === 'accepted' ? 'queued' : 'succeeded');
    expect(job.acknowledged_at).not.toBeNull();
    expect(await Activity.query().where('action', 'secret.read').count()).toBe(1);
    if (state === 'succeeded') expect((await appsOf(account))[machine.id + ':shop'].versions).toEqual({ 'secret/shop': 3 });
});

test('a deploy the gateway turns down leaves no read in the activity log', async () => {
    FakeOpenBao.install().secrets = { 'secret/data/shop': { DB_PASSWORD: 'value-the-panel-never-sees' } };
    Http.fake({ '127.0.0.1:8090/*/control': Http.response({ ok: true }), '127.0.0.1:8090/*/commands': Http.response({ error: 'busy' }, 500) });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);

    await expect(secretsDeploy(await secretsMachine(workspace), { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' })).rejects.toThrow('The gateway could not queue the deploy job.');

    expect((await DaemonJob.query().sole()).state).toBe('refused');
    expect(await Activity.query().where('action', 'secret.read').exists()).toBe(false);
});

test('an AppRole account signs in for the wrapped reads in its namespace, then gives its token back', async () => {
    const bao = secretsBao();
    bao.secrets = { 'apps/shop/db': { password: 'value-the-panel-never-sees' }, 'apps/shop/mail': { key: 'value-the-panel-never-sees' } };
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace, { ...APPROLE, namespace: 'team-a' }, 'apps', 1);

    await secretsDeploy(await secretsMachine(workspace), { DB_PASSWORD: 'bao://apps/shop/db#password', MAIL_KEY: 'bao://apps/shop/mail#key' });

    const [sent] = secretsSent();
    expect(sent.secrets).toStrictEqual({
        address: 'https://bao.example.com:8200',
        namespace: 'team-a',
        kv: 1,
        wraps: [
            { token: 's.wrap-1', expires_at: SECRETS_EXPIRE, env: { DB_PASSWORD: 'password' } },
            { token: 's.wrap-2', expires_at: SECRETS_EXPIRE, env: { MAIL_KEY: 'key' } },
        ],
    });
    expect(bao.called()).toEqual(['POST auth/approle/login', 'GET apps/shop/db', 'GET apps/shop/mail', 'POST auth/token/revoke-self']);
    expect(bao.calls[1]).toMatchObject({ token: FakeOpenBao.LOGIN_TOKEN, namespace: 'team-a', wrap: '180' });
    expect(JSON.stringify(sent)).not.toContain(FakeOpenBao.LOGIN_TOKEN);
    expect(JSON.stringify(sent)).not.toContain(FakeOpenBao.SECRET_ID);
});

test('a deploy without references is sent as before, and OpenBao isn’t asked anything', async () => {
    const bao = secretsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);

    await secretsDeploy(await secretsMachine(workspace, false), { APP_ENV: 'production', DOCS: 'see bao://secret/shop#KEY' });

    const [sent] = secretsSent();
    expect(sent.env).toEqual({ APP_ENV: 'production', DOCS: 'see bao://secret/shop#KEY' });
    expect(sent).not.toHaveProperty('secrets');
    expect(bao.calls).toEqual([]);
});

type Arrange = (workspace: Workspace, bao: FakeOpenBao) => Promise<unknown>;

pestTest(
    'a deploy that can’t get its secrets is refused with the reason, and nothing is sent',
    {
        'a daemon that can’t fetch secrets yet': [
            async (w: Workspace) => {
                // No first release named, so the refusal can’t tell the daemon from the gateway.
                config({ 'daemon.deploy_secrets_since': null });
                const machine = await secretsMachine(w, false);
                await secretsAccount(w);

                return machine;
            },
            { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' },
            'This machine’s daemon, or the gateway between it and ServerOS, is too old to fetch secrets from OpenBao. Update whichever is older, then deploy again.',
        ],
        'a reference outside the connected mount': [
            (w: Workspace) => secretsAccount(w),
            { DB_PASSWORD: 'bao://kv/shop#DB_PASSWORD' },
            'DB_PASSWORD points at kv/shop, which isn’t in the mount of a connected OpenBao. Start it with the mount, like bao://secret/shop#KEY.',
        ],
        'a reference that isn’t one': [
            (w: Workspace) => secretsAccount(w),
            { DB_PASSWORD: 'bao://secret/shop' },
            'DB_PASSWORD isn’t a secret reference ServerOS can read. Write it like bao://secret/shop#DB_PASSWORD: the mount, the secret, then the key.',
        ],
        'a reference with a newline at the end': [
            (w: Workspace) => secretsAccount(w),
            { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD\n' },
            'DB_PASSWORD has spaces or quotes around a secret reference. Take them out, so it reads like bao://secret/shop#DB_PASSWORD.',
        ],
        'a reference with a newline before its key': [
            (w: Workspace) => secretsAccount(w),
            { DB_PASSWORD: 'bao://secret/shop\n#DB_PASSWORD' },
            'DB_PASSWORD isn’t a secret reference ServerOS can read. Write it like bao://secret/shop#DB_PASSWORD: the mount, the secret, then the key.',
        ],
        'a reference pasted with a space in front': [
            (w: Workspace) => secretsAccount(w),
            { DB_PASSWORD: ' bao://secret/shop#DB_PASSWORD' },
            'DB_PASSWORD has spaces or quotes around a secret reference. Take them out, so it reads like bao://secret/shop#DB_PASSWORD.',
        ],
        'a reference pasted in quotes': [
            (w: Workspace) => secretsAccount(w),
            { DB_PASSWORD: '"bao://secret/shop#DB_PASSWORD"' },
            'DB_PASSWORD has spaces or quotes around a secret reference. Take them out, so it reads like bao://secret/shop#DB_PASSWORD.',
        ],
        'a key longer than machines take': [
            (w: Workspace) => secretsAccount(w),
            { DB_PASSWORD: 'bao://secret/shop#' + 'k'.repeat(129) },
            'DB_PASSWORD isn’t a secret reference ServerOS can read. Write it like bao://secret/shop#DB_PASSWORD: the mount, the secret, then the key.',
        ],
        'a path longer than machines take': [
            (w: Workspace) => secretsAccount(w),
            { DB_PASSWORD: 'bao://secret/' + 'p'.repeat(501) + '#DB_PASSWORD' },
            'DB_PASSWORD points at a secret path longer than 507 characters, which machines can’t take. Use a shorter path.',
        ],
        'a reference only the build would get': [
            (w: Workspace) => secretsAccount(w),
            { APP_ENV: 'production' },
            'SITE_KEY points at a secret in OpenBao, and only the running app gets those, not its build. Tick Runtime for it, or give the build a plain value.',
        ],
        'a secret OpenBao doesn’t have': [
            (w: Workspace) => secretsAccount(w),
            { API_KEY: 'bao://secret/missing#key' },
            'The secrets for this deploy couldn’t be fetched from OpenBao (bao.example.com). It has no secret at secret/data/missing, which API_KEY points at.',
        ],
        'a secret the sign-in can’t read': [
            async (w: Workspace, bao: FakeOpenBao) => {
                await secretsAccount(w);
                bao.unreadable = ['secret/data/shop'];
            },
            { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' },
            'The secrets for this deploy couldn’t be fetched from OpenBao (bao.example.com). Its sign-in can’t read the secret for DB_PASSWORD. Give its policy read on secret/data/shop.',
        ],
        'an OpenBao address with a newline at the end': [
            (w: Workspace) => secretsAccount(w, { url: 'https://bao.example.com:8200\n' }),
            { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' },
            'Machines fetch secrets from OpenBao over https at its own address, and https://bao.example.com:8200\n isn’t one. Connect it at an address like https://bao.example.com:8200.',
        ],
        'an OpenBao machines can’t reach over https': [
            (w: Workspace) => secretsAccount(w, { url: 'https://bao.example.com:8200/bao' }),
            { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' },
            'Machines fetch secrets from OpenBao over https at its own address, and https://bao.example.com:8200/bao isn’t one. Connect it at an address like https://bao.example.com:8200.',
        ],
    } as Record<string, [Arrange, Record<string, string>, string]>,
    async (arrange, env, message) => {
        const bao = secretsBao();
        const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
        const arranged = await arrange(workspace, bao);
        const machine = arranged !== null && typeof arranged === 'object' && 'deploy_secrets' in (arranged as object) ? (arranged as Machine) : await secretsMachine(workspace);

        // A build that is given SITE_KEY, as a Dockerfile app's build is when the setting's Build switch is on.
        const build = { build: { method: 'dockerfile', args: { SITE_KEY: 'bao://secret/shop#site' } } };
        await expect(secretsDeploy(machine, env, env.APP_ENV !== undefined ? build : {})).rejects.toThrow(message);

        const job = await DaemonJob.query().sole();
        expect(job.state).toBe('refused');
        expect((job.error as Bag).message).toBe(message);
        expect(secretsSent()).toEqual([]);
    },
);

test('a retried deploy asks for fresh tokens', async () => {
    const bao = secretsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);
    const job = await secretsDeploy(await secretsMachine(workspace), { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' });
    await job.forceFill({ state: 'failed', finished_at: now() }).save();

    await DaemonJobQueue.make().retry(job, await ownerOf(workspace));

    expect(secretsSent().map((sent) => (secretsOf(sent).wraps as Bag[])[0])).toEqual([
        { token: 's.wrap-1', expires_at: SECRETS_EXPIRE, env: { DB_PASSWORD: 'DB_PASSWORD' } },
        { token: 's.wrap-2', expires_at: SECRETS_EXPIRE, env: { DB_PASSWORD: 'DB_PASSWORD' } },
    ]);
    expect(bao.wrapped).toHaveLength(2);
});

pestTest(
    'each token says when it runs out, from OpenBao’s creation time and ttl, and is sent without one OpenBao didn’t date',
    {
        'nanoseconds, in UTC': ['2026-12-06T09:00:00.123456789Z', SECRETS_EXPIRE],
        'another offset': ['2026-12-06T10:00:00+01:00', SECRETS_EXPIRE],
        'not given': [null, null],
        'not a time': ['soon', null],
    } as Record<string, [string | null, number | null]>,
    async (created, expires) => {
        const bao = secretsBao();
        bao.wrapCreated = created;
        const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
        await secretsAccount(workspace);

        await secretsDeploy(await secretsMachine(workspace), { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' });

        const expected: Bag = { token: 's.wrap-1', expires_at: expires, env: { DB_PASSWORD: 'DB_PASSWORD' } };
        expect(secretsOf(secretsSent()[0]).wraps).toStrictEqual([Object.fromEntries(Object.entries(expected).filter(([, value]) => value !== null))]);
    },
);

test('a daemon says in its hello whether deploys can carry secrets, and one that leaves it out is never sent them', async () => {
    config({ 'daemon.deploy_secrets_since': null });
    secretsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);
    const machine = await secretsMachine(workspace, false);
    await machine.forceFill({ certificate_serial: 'abc123' }).save();
    const hello = async (extra: Bag) =>
        (
            await postJson(
                '/api/gateway/hello',
                { serial: 'abc123', hello: { machine_id: machine.uid, daemon_version: '0.2.0', supported_majors: [1], facts: { hostname: 'web-1' }, ...extra } },
                { 'X-Gateway-Secret': 'test-gateway-secret' },
            )
        ).assertOk();

    await hello({ deploy_secrets: true });
    expect((await machine.refresh()).deploy_secrets).toBe(true);
    await secretsDeploy(machine, { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' });
    expect(secretsSent()).toHaveLength(1);

    // The same machine on an older daemon again: nothing in its hello, so the next deploy is refused.
    await hello({});
    expect((await machine.refresh()).deploy_secrets).toBe(false);
    await expect(secretsDeploy(machine, { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' })).rejects.toThrow(
        'This machine’s daemon, or the gateway between it and ServerOS, is too old to fetch secrets from OpenBao. Update whichever is older, then deploy again.',
    );
    expect(secretsSent()).toHaveLength(1);
});

test('a daemon that says in its hello it checks where a token was made is sent each token’s path, and one that leaves it out isn’t', async () => {
    const bao = secretsBao();
    bao.secrets['secret/data/apps/web'] = { KEY: 'the-web-key' };
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);
    const machine = await secretsMachine(workspace);
    await machine.forceFill({ certificate_serial: 'abc123' }).save();
    const hello = async (extra: Bag) =>
        (
            await postJson(
                '/api/gateway/hello',
                { serial: 'abc123', hello: { machine_id: machine.uid, daemon_version: '0.2.0', supported_majors: [1], facts: { hostname: 'web-1' }, deploy_secrets: true, ...extra } },
                { 'X-Gateway-Secret': 'test-gateway-secret' },
            )
        ).assertOk();
    const env = { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD', WEB_KEY: 'bao://secret/apps/web#KEY' };
    const wrapsOf = (sent: Bag): Bag[] => secretsOf(sent).wraps as Bag[];

    // A daemon from before the check: no path, as before.
    await hello({});
    expect((await machine.refresh()).deploy_secrets_path).toBe(false);
    await secretsDeploy(machine, env);
    expect(wrapsOf(secretsSent()[0]).map((wrap) => 'path' in wrap)).toEqual([false, false]);

    // One that checks it: each token with the API path it was made by reading, the same as OpenBao's creation_path.
    await hello({ deploy_secrets_path: true });
    expect((await machine.refresh()).deploy_secrets_path).toBe(true);
    await secretsDeploy(machine, env);
    expect(wrapsOf(secretsSent()[1]).map((wrap) => wrap.path)).toEqual(['secret/data/shop', 'secret/data/apps/web']);
    expect(wrapsOf(secretsSent()[1]).map((wrap) => wrap.env)).toEqual([{ DB_PASSWORD: 'DB_PASSWORD' }, { WEB_KEY: 'KEY' }]);

    // The longest path a reference can have fits what the daemon takes, data/ and all.
    const longest = 'p'.repeat(SecretReferences.MAX_PATH - 'secret/'.length);
    bao.secrets['secret/data/' + longest] = { KEY: 'the-long-key' };
    await secretsDeploy(machine, { LONG_KEY: 'bao://secret/' + longest + '#KEY' });
    expect((wrapsOf(secretsSent()[2])[0].path as string).length).toBe(512);

    // The same machine on an older daemon again, whose hello leaves it out, stops getting it.
    await hello({});
    expect((await machine.refresh()).deploy_secrets_path).toBe(false);
    await secretsDeploy(machine, env);
    expect(wrapsOf(secretsSent()[3]).map((wrap) => 'path' in wrap)).toEqual([false, false]);
});

pestTest(
    'a machine that isn’t sent secrets is told which side to update, once the first daemon release that says so is known',
    {
        // The daemon says deploy_secrets from 0.1.1-pre.60, so one at or past it lost it on the way: the gateway is older.
        'a daemon that says it, through a gateway that drops it': [
            '0.1.1-pre.60',
            '0.1.1-pre.61',
            'This machine’s daemon can fetch secrets from OpenBao, but the gateway between it and ServerOS is older and leaves that out. Update the gateway, then deploy again.',
        ],
        'a daemon older than that': ['0.1.1-pre.60', '0.1.1-pre.59', 'This machine’s daemon can’t fetch secrets from OpenBao yet. Update it, then deploy again.'],
        'a daemon version the panel can’t read': [
            '0.1.1-pre.60',
            'nightly',
            'This machine’s daemon, or the gateway between it and ServerOS, is too old to fetch secrets from OpenBao. Update whichever is older, then deploy again.',
        ],
        // Built from source, it may be from before the capability or after it: only a release number says.
        'a build made on the machine': [
            '0.1.1-pre.60',
            '0.1.1-pre.61-local',
            'This machine’s daemon, or the gateway between it and ServerOS, is too old to fetch secrets from OpenBao. Update whichever is older, then deploy again.',
        ],
        'no release known to say it yet': [
            null,
            '0.1.1-pre.61',
            'This machine’s daemon, or the gateway between it and ServerOS, is too old to fetch secrets from OpenBao. Update whichever is older, then deploy again.',
        ],
    } as Record<string, [string | null, string, string]>,
    async (since, version, message) => {
        secretsBao();
        config({ 'daemon.deploy_secrets_since': since });
        const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
        await secretsAccount(workspace);
        const machine = await secretsMachine(workspace, false);
        await machine.forceFill({ daemon_version: version }).save();

        await expect(secretsDeploy(machine, { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' })).rejects.toThrow(message);
        expect(((await DaemonJob.query().sole()).error as Bag).message).toBe(message);
        expect(secretsSent()).toEqual([]);
    },
);

pestTest(
    'unless told otherwise, the panel takes v0.1.1-pre.59 as the first daemon release that says deploy_secrets',
    {
        'the release before': ['v0.1.1-pre.58', 'This machine’s daemon can’t fetch secrets from OpenBao yet. Update it, then deploy again.'],
        'that release': [
            'v0.1.1-pre.59',
            'This machine’s daemon can fetch secrets from OpenBao, but the gateway between it and ServerOS is older and leaves that out. Update the gateway, then deploy again.',
        ],
    } as Record<string, [string, string]>,
    async (version, message) => {
        secretsBao();
        const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
        await secretsAccount(workspace);
        const machine = await secretsMachine(workspace, false);
        await machine.forceFill({ daemon_version: version }).save();

        await expect(secretsDeploy(machine, { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' })).rejects.toThrow(message);
    },
);

test('a token turned down with time left is in the activity log by app, machine and setting, never said to be used, and other events are left alone', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await secretsMachine(workspace);
    const event = (kind: string) => ({
        v: 1,
        kind: 'event',
        payload: {
            kind,
            severity: 'warning',
            summary: 'A one-time OpenBao token for API_KEY, DB_PASSWORD was already used before this machine could unwrap it',
            detail: 'OpenBao at bao.example.com:8200 turned the token down before it ran out.',
            service: 'shop',
            data: { host: 'bao.example.com:8200', settings: 'API_KEY,DB_PASSWORD' },
        },
    });

    (await postJson('/api/gateway/machines/' + machine.uid + '/ingest', { envelopes: [event('secret_token_used'), event('disk_threshold')] }, { 'X-Gateway-Secret': 'test-gateway-secret' })).assertOk();

    const used = await Activity.query().sole();
    expect(used.action).toBe('secret.token_used');
    expect(used.subject).toBe('shop');
    expect(used.machine_id).toBe(machine.id);
    expect(used.user_id).toBeNull();
    // What an older daemon sends is kept as it was: the host and the settings, nothing more.
    expect(used.meta).toEqual({ host: 'bao.example.com:8200', settings: ['API_KEY', 'DB_PASSWORD'] });
    expect(await ActivityLine.describe(used, true)).toMatchObject({
        verb: 'stopped a deploy of',
        subject: 'shop',
        after: '(API_KEY, DB_PASSWORD from OpenBao at bao.example.com:8200): OpenBao turned down its one-time token before it was due to run out, so it may already have been used. Have an OpenBao operator look for its wrap and any unwrap of it in the audit log.',
        tone: 'bad',
    });
});

/** A daemon's event about a one-time token for the shop app, through the gateway, with `data` added to the host and settings. */
async function secretTokenEvent(machine: Machine, kind: string, data: Bag = {}, service = 'shop'): Promise<void> {
    const payload = {
        kind,
        severity: 'warning',
        summary: 'A one-time OpenBao token for API_KEY wasn’t made for the path the panel named',
        service,
        detail: 'the one-time token for API_KEY wasn’t made for secret/data/shop. The deploy of shop stopped before anything was built.',
        data: { host: 'bao.example.com:8200', settings: 'API_KEY', ...data },
    };
    (await postJson('/api/gateway/machines/' + machine.uid + '/ingest', { envelopes: [{ v: 1, kind: 'event', payload }] }, { 'X-Gateway-Secret': 'test-gateway-secret' })).assertOk();
}

test('a token made for another path, or by sys/wrapping/wrap, is in the activity log with the path and why, never said to be used', async () => {
    const machine = await secretsMachine(await WorkspaceFactory.new().onPlan(Plan.Pro).create());

    await secretTokenEvent(machine, 'secret_token_mismatch', { path: 'secret/data/shop', reason: 'other_path' });
    await secretTokenEvent(machine, 'secret_token_mismatch', { path: 'secret/data/blog', reason: 'wrap_route' }, 'blog');

    const [other, wrap] = await Activity.query().orderBy('id').get();
    expect(other.only(['action', 'subject', 'machine_id', 'user_id'])).toEqual({ action: 'secret.token_mismatch', subject: 'shop', machine_id: machine.id, user_id: null });
    expect(other.meta).toEqual({ host: 'bao.example.com:8200', settings: ['API_KEY'], path: 'secret/data/shop', reason: 'other_path' });
    expect(ActivityLine.describe(other, true)).toMatchObject({
        verb: 'stopped a deploy of',
        subject: 'shop',
        after: '(API_KEY from OpenBao at bao.example.com:8200): its one-time token wasn’t made for secret/data/shop, so it wasn’t unwrapped. Have an OpenBao operator look for its wrap in the audit log.',
        tone: 'bad',
    });
    expect(wrap.meta).toEqual({ host: 'bao.example.com:8200', settings: ['API_KEY'], path: 'secret/data/blog', reason: 'wrap_route' });
    expect(ActivityLine.describe(wrap, true).after).toBe(
        '(API_KEY from OpenBao at bao.example.com:8200): its one-time token was made with sys/wrapping/wrap, which wraps whatever it is given, so it wasn’t unwrapped. Have an OpenBao operator look for its wrap in the audit log.',
    );
});

pestTest(
    'a mismatch keeps only a path the panel could have sent and a reason it knows, and nothing else the daemon adds',
    {
        neither: [{}, {}],
        'a reason it doesn’t know': [{ reason: 'someone_else', path: 'secret/data/shop' }, { path: 'secret/data/shop' }],
        'a path with a space': [{ reason: 'other_path', path: 'secret/data/my shop' }, { reason: 'other_path' }],
        'a path that climbs out': [{ reason: 'other_path', path: 'secret/../sys/raw' }, { reason: 'other_path' }],
        'a path with a line break': [{ reason: 'other_path', path: 'secret/data/shop\n' }, { reason: 'other_path' }],
        'a path longer than the daemon takes': [{ reason: 'other_path', path: 'secret/data/' + 'a'.repeat(501) }, { reason: 'other_path' }],
        'neither is text': [{ reason: ['other_path'], path: ['secret/data/shop'] }, {}],
    } as Record<string, [Bag, Bag]>,
    async (data, kept) => {
        const machine = await secretsMachine(await WorkspaceFactory.new().onPlan(Plan.Pro).create());

        await SecretReferences.tokenMismatch(machine, {
            kind: 'secret_token_mismatch',
            service: 'shop',
            data: { host: 'bao.example.com:8200', settings: 'API_KEY', ...data, token: 'fake-wrap-token-not-real', value: 'fake-secret-value' },
        });

        const entry = await Activity.query().sole();
        expect(entry.meta).toEqual({ host: 'bao.example.com:8200', settings: ['API_KEY'], ...kept });
        expect(ActivityLine.describe(entry, true).after).toBe(
            '(API_KEY from OpenBao at bao.example.com:8200): its one-time token wasn’t made for the path ServerOS read, so it wasn’t unwrapped. Have an OpenBao operator look for its wrap in the audit log.',
        );
    },
);

test('a path as long as the daemon takes is kept', async () => {
    const machine = await secretsMachine(await WorkspaceFactory.new().onPlan(Plan.Pro).create());
    const path = 'secret/data/' + 'a'.repeat(500);

    await secretTokenEvent(machine, 'secret_token_mismatch', { path, reason: 'other_path' });

    expect(path.length).toBe(SecretReferences.MAX_PATH + 5);
    expect(((await Activity.query().sole()).meta as Bag).path).toBe(path);
});

test('a token OpenBao turned down with no time left is in the activity log as invalid or unavailable, never said to be used', async () => {
    const machine = await secretsMachine(await WorkspaceFactory.new().onPlan(Plan.Pro).create());

    await secretTokenEvent(machine, 'secret_token_invalid', { path: 'secret/data/shop', reason: 'other_path' });

    const entry = await Activity.query().sole();
    expect([entry.action, entry.subject]).toEqual(['secret.token_invalid', 'shop']);
    // Only the host and settings: this kind has no path or reason to keep.
    expect(entry.meta).toEqual({ host: 'bao.example.com:8200', settings: ['API_KEY'] });
    expect(ActivityLine.describe(entry, true)).toMatchObject({
        verb: 'stopped a deploy of',
        after: '(API_KEY from OpenBao at bao.example.com:8200): OpenBao says its one-time token is invalid or unavailable. It may have run out, been revoked or been used. Check whether the deploy waited until the token ran out, and look in OpenBao’s audit log for a revoke or unwrap of it.',
        tone: 'warn',
    });
});

pestTest(
    'each kind of token event gets one entry per app and machine every 5 minutes, and a few names the panel can’t name',
    {
        'made elsewhere': ['secret_token_mismatch', 'secret.token_mismatch'],
        'invalid or unavailable': ['secret_token_invalid', 'secret.token_invalid'],
    } as Record<string, [string, string]>,
    async (kind, action) => {
        const machine = await secretsMachine(await WorkspaceFactory.new().onPlan(Plan.Pro).create());
        await secretsDeployed(machine, 'shop');
        const entries = () => Activity.query().where('action', action).orderBy('id').pluck('subject');

        await secretTokenEvent(machine, kind);
        await secretTokenEvent(machine, kind);
        // Another kind for the same app has its own slot.
        await secretTokenEvent(machine, 'secret_token_used');
        for (let i = 0; i < 10; i++) await secretTokenEvent(machine, kind, {}, `made-up-${i}`);
        expect(await entries()).toEqual(['shop', 'made-up-0', 'made-up-1', 'made-up-2', 'made-up-3', 'made-up-4']);
        expect(await Activity.query().where('action', 'secret.token_used').count()).toBe(1);

        travel(SecretReferences.TOKEN_USED_QUIET + 1).seconds();
        await secretTokenEvent(machine, kind);
        expect(await entries()).toEqual(['shop', 'made-up-0', 'made-up-1', 'made-up-2', 'made-up-3', 'made-up-4', 'shop']);
    },
);

/** A deploy the panel sent for this app on this machine, which is what makes the app's name one the panel knows there. */
async function secretsDeployed(machine: Machine, service: string): Promise<void> {
    await DaemonJob.query().create({ id: randomUUID(), machine_id: machine.id, kind: 'deploy', service, state: 'failed', log: [], command: { job: { type: 'deploy', service } } });
}

test('a machine can’t fill the activity log by changing the app it names: only a few names the panel never deployed there get an entry', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await secretsMachine(workspace);
    const other = await secretsMachine(workspace);
    for (const [on, service] of [[machine, 'shop'], [machine, 'blog'], [other, 'made-up-0']] as [Machine, string][]) {
        await secretsDeployed(on, service);
    }
    const used = (on: Machine, service: string) => SecretReferences.tokenUsed(on, { kind: 'secret_token_used', service, data: { host: 'bao.example.com:8200', settings: 'DB_PASSWORD' } });
    const subjects = () => Activity.query().orderBy('id').pluck('subject');

    // Twenty names it was never sent a deploy for, one of them deployed on another machine: the first few get an entry, each once.
    for (const i of [...Array.from({ length: 20 }, (_, n) => n), 0, 1]) {
        await used(machine, `made-up-${i}`);
    }
    expect(await subjects()).toEqual(['made-up-0', 'made-up-1', 'made-up-2', 'made-up-3', 'made-up-4']);
    expect(SecretReferences.TOKEN_USED_UNNAMED).toBe(5);

    // Each app it was sent a deploy for gets its own entry, once.
    await used(machine, 'shop');
    await used(machine, 'shop');
    await used(machine, 'blog');
    expect(await subjects()).toEqual(['made-up-0', 'made-up-1', 'made-up-2', 'made-up-3', 'made-up-4', 'shop', 'blog']);

    // An app's deploy from long ago doesn't count, and a new window starts after 5 minutes.
    await DaemonJob.query().where('service', 'blog').update({ updated_at: now().subDays(2) });
    travel(10).minutes();
    await used(machine, 'blog');
    await used(machine, 'made-up-5');
    expect(await subjects()).toEqual(['made-up-0', 'made-up-1', 'made-up-2', 'made-up-3', 'made-up-4', 'shop', 'blog', 'blog', 'made-up-5']);
});

test('two apps the panel can’t name each get an entry from the same machine within 5 minutes', async () => {
    const machine = await secretsMachine(await WorkspaceFactory.new().onPlan(Plan.Pro).create());
    const used = (service: string) => SecretReferences.tokenUsed(machine, { kind: 'secret_token_used', service, data: { host: 'bao.example.com:8200', settings: 'DB_PASSWORD' } });

    await used('shop');
    await used('blog');
    await used('shop');

    expect(await Activity.query().orderBy('id').pluck('subject')).toEqual(['shop', 'blog']);
});

test('an app’s database is never found from a setting that points at a secret', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await secretsMachine(workspace);
    await machine
        .forceFill({ inventory: { services: [{ key: 'docker:pg', name: 'secret', kind: 'database', ports: [5432], details: { managed: 'true', backup: 'pg_dumpall' } }] } })
        .save();

    // Read as a URL, bao://secret/shop#url is at the host secret, which is the database's name here.
    expect(AppDatabase.detect(machine, { DATABASE_URL: 'bao://secret/shop#url', DB_HOST: 'bao://secret/shop#host' })).toBeNull();
    expect(AppDatabase.detect(machine, { DATABASE_URL: 'postgres://app:pw@secret:5432/app' })?.key ?? null).toBe('docker:pg');
});

test('a build is never given a reference, only the running app its value', async () => {
    const bao = secretsBao();
    bao.secrets['secret/data/shop'].site = 'value-the-panel-never-sees';
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);
    const file = BuildSettings.BUILD_ENV_FILE;

    const job = await secretsDeploy(
        await secretsMachine(workspace),
        { NEXT_PUBLIC_SITE: 'bao://secret/shop#site', NEXT_PUBLIC_NAME: 'Shop' },
        {
            build: { method: 'dockerfile', args: { NEXT_PUBLIC_SITE: 'bao://secret/shop#site', NEXT_PUBLIC_NAME: 'Shop' } },
            files: { [file]: 'NEXT_PUBLIC_NAME="Shop"\nNEXT_PUBLIC_SITE="bao://secret/shop#site"\n' },
        },
    );

    const [sent] = secretsSent();
    expect((sent.build as Bag).args).toEqual({ NEXT_PUBLIC_NAME: 'Shop' });
    expect((sent.files as Bag)[file]).toBe('NEXT_PUBLIC_NAME="Shop"\n');
    expect(sent.env).toEqual({ NEXT_PUBLIC_NAME: 'Shop' });
    expect((secretsOf(sent).wraps as Bag[])[0].env).toEqual({ NEXT_PUBLIC_SITE: 'site' });
    // The job keeps what was asked for: it's only left out as it goes to the machine.
    const kept = ((await job.fresh())!.command as Bag).job as Bag;
    expect(((kept.build as Bag).args as Bag).NEXT_PUBLIC_SITE).toBe('bao://secret/shop#site');

    // A build that held nothing else is sent an empty list, never none, as BuildSettings sends one.
    await secretsDeploy(await secretsMachine(workspace), { SITE: 'bao://secret/shop#site' }, { build: { method: 'dockerfile', args: { SITE: 'bao://secret/shop#site' } } });
    expect(JSON.parse(commandRequests().at(-1)!.body()).command.job.build.args).toEqual({});
});

test('a namespace longer than machines take is refused when connecting', async () => {
    const failed = await new OpenBaoProvider().verify({ url: 'https://bao.example.com:8200', secret: FakeOpenBao.TOKEN, namespace: 'a'.repeat(257) }).then(
        () => null,
        (e: unknown) => e,
    );
    expect(failed).toBeInstanceOf(IntegrationFailed);
    expect((failed as IntegrationFailed).field).toBe('namespace');
});

pestTest(
    'an OpenBao that never answers holds a deploy for one short try, then it is refused',
    {
        'the wrapped read': [{}, 'secret/data/shop'],
        'the AppRole sign-in': [APPROLE, 'auth/approle/login'],
    } as Record<string, [Record<string, string>, string]>,
    async (credentials, hangs) => {
        const bao = secretsBao();
        bao.hanging = [hangs];
        const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
        await secretsAccount(workspace, credentials);
        const machine = await secretsMachine(workspace);

        await expect(secretsDeploy(machine, { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' })).rejects.toThrow('The secrets for this deploy couldn’t be fetched from OpenBao (bao.example.com).');

        expect(bao.calls.filter((call) => call.path === hangs)).toHaveLength(1);
        expect([...new Set(timeoutsOf(bao))]).toEqual([OpenBaoClient.QUICK_TIMEOUT]);
        expect((await DaemonJob.query().sole()).state).toBe('refused');
        expect(secretsSent()).toEqual([]);
        Sleep.assertNeverSlept();
    },
);

test('a deploy refused as it is sent never mints a token, since tokens are asked for last', async () => {
    const bao = secretsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);
    // A private repository on a daemon too old to be given its token: GitHubAppTest's set-up, refused as the repository token is added.
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    config({
        'services.github_app': { id: '12345', slug: 'serveros', client_id: 'Iv1.abc', client_secret: 'shh', private_key: Buffer.from(pem).toString('base64') },
        'daemon.repo_token_since': '9.0.0',
    });
    await workspace.githubInstallations().create({ installation_id: 777, account_login: 'acme', account_type: 'Organization' });
    Http.fake({ 'api.github.com/app/installations/777/access_tokens': Http.response({ token: 'ghs_deploy' }, 201) });
    const machine = await secretsMachine(workspace);

    await expect(
        DaemonJobQueue.make().deploy(machine, await ownerOf(workspace), {
            type: 'deploy',
            service: 'shop',
            repo: 'https://github.com/acme/shop',
            commit: 'a'.repeat(40),
            env: { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' },
        }),
    ).rejects.toThrow('daemon is too old to deploy private repositories');

    expect(bao.wrapped).toEqual([]);
    expect(bao.calls).toEqual([]);
    expect((await DaemonJob.query().sole()).state).toBe('refused');
});

test('a deploy whose settings are all references still sends its settings as a map', async () => {
    secretsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);

    await secretsDeploy(await secretsMachine(workspace), { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' });

    const requests = commandRequests();
    expect(requests).toHaveLength(1);
    expect(requests[0].body()).toContain('"env":{}');
});

test('a daemon that says a token was used again and again gets one entry per app and machine every 5 minutes', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await secretsMachine(workspace);
    for (const service of ['shop', 'blog']) {
        await secretsDeployed(machine, service);
    }
    const used = async (service: string) =>
        (
            await postJson(
                '/api/gateway/machines/' + machine.uid + '/ingest',
                {
                    envelopes: [
                        {
                            v: 1,
                            kind: 'event',
                            payload: {
                                kind: 'secret_token_used',
                                severity: 'warning',
                                summary: 'A one-time OpenBao token was already used',
                                service,
                                data: { host: 'bao.example.com:8200', settings: 'DB_PASSWORD' },
                            },
                        },
                    ],
                },
                { 'X-Gateway-Secret': 'test-gateway-secret' },
            )
        ).assertOk();
    const entries = () => Activity.query().where('action', 'secret.token_used').orderBy('id').pluck('subject');

    await used('shop');
    await used('shop');
    await used('shop');
    // Another app on the same machine is its own entry.
    await used('blog');
    expect(await entries()).toEqual(['shop', 'blog']);

    travel(SecretReferences.TOKEN_USED_QUIET + 1).seconds();
    await used('shop');
    expect(await entries()).toEqual(['shop', 'blog', 'shop']);
});

test('a proxy that drops the wrap header gets the deploy refused, and the plain value it let through is kept nowhere', async () => {
    const bao = secretsBao();
    bao.dropsWrapHeader = true;
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);
    const spy: LogSpy = Log.spy();
    Exceptions.fake();

    await expect(secretsDeploy(await secretsMachine(workspace), { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' })).rejects.toThrow(
        'OpenBao answered without a one-time token for the secret. Check nothing between ServerOS and OpenBao drops the X-Vault-Wrap-TTL header.',
    );

    // OpenBao did answer with the value: the panel read it and threw it away.
    expect(bao.calls.filter((call) => call.path === 'secret/data/shop')).toHaveLength(1);
    expect(secretsSent()).toEqual([]);
    const kept = JSON.stringify([(await DaemonJob.query().get()).map((j) => j.toArray()), (await Activity.query().get()).map((a) => a.toArray()), spy.calls]);
    expect(kept).not.toContain('value-the-panel-never-sees');
    Exceptions.assertNothingReported();
});

pestTest(
    'a deploy reading many secrets from a slow OpenBao waits 20 seconds in all, then it is refused',
    {
        'a token': [{}],
        'an AppRole': [APPROLE],
    } as Record<string, [Record<string, string>]>,
    async (credentials) => {
        const bao = secretsBao();
        const env: Record<string, string> = {};
        for (let n = 1; n <= 10; n++) {
            bao.secrets[`secret/data/app${n}`] = { KEY: 'value-the-panel-never-sees' };
            env[`SETTING_${n}`] = `bao://secret/app${n}#KEY`;
        }
        // Each call answers, just before its own 5 second timeout would.
        bao.takes = 4;
        const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
        await secretsAccount(workspace, credentials);
        const machine = await secretsMachine(workspace);
        freezeTime();

        await expect(secretsDeploy(machine, env)).rejects.toThrow(
            'The secrets for this deploy couldn’t be fetched from OpenBao (bao.example.com). OpenBao took longer than 20 seconds in all to answer for this deploy. Check it’s answering quickly, then deploy again.',
        );

        // Five calls of 4 seconds fill the 20: the last is given only what was left, and nothing is asked after it, not even to give the token back.
        expect(timeoutsOf(bao)).toEqual([5, 5, 5, 5, 4.0]);
        expect(bao.calls).toHaveLength(5);
        expect(bao.called()).not.toContain('POST auth/token/revoke-self');
        expect((await DaemonJob.query().sole()).state).toBe('refused');
        expect(secretsSent()).toEqual([]);
        // Well inside the 3 minutes a token lasts, so the first one is still good when the job goes.
        expect(OpenBaoClient.DEADLINE).toBeLessThan(SecretReferences.WRAP_TTL / 2);
    },
);

test('a deploy reading many secrets inside the 20 seconds is sent, and an AppRole gives its token back', async () => {
    const bao = secretsBao();
    const env: Record<string, string> = {};
    for (let n = 1; n <= 6; n++) {
        bao.secrets[`secret/data/app${n}`] = { KEY: 'value-the-panel-never-sees' };
        env[`SETTING_${n}`] = `bao://secret/app${n}#KEY`;
    }
    bao.takes = 1;
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace, APPROLE);
    freezeTime();

    await secretsDeploy(await secretsMachine(workspace), env);

    // The sign-in, each secret's version and wrapped read, and the revoke: 14 seconds.
    expect(bao.called()).toHaveLength(14);
    expect(bao.calls.at(-1)!.path).toBe('auth/token/revoke-self');
    expect(secretsOf(secretsSent()[0]).wraps).toHaveLength(6);
});

test('with no OpenBao connected, a value that starts with bao:// is a plain value and goes as it is', async () => {
    const bao = secretsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await secretsMachine(workspace, false);

    await secretsDeploy(machine, { NOTE: 'bao://secret/shop#DB_PASSWORD', SITE_KEY: ' bao://x' }, { build: { method: 'dockerfile', args: { SITE_KEY: ' bao://x' } } });

    const job = secretsSent()[0];
    expect(job.env).toEqual({ NOTE: 'bao://secret/shop#DB_PASSWORD', SITE_KEY: ' bao://x' });
    expect((job.build as Bag).args).toEqual({ SITE_KEY: ' bao://x' });
    expect(job).not.toHaveProperty('secrets');
    expect(bao.calls).toEqual([]);
});

test('a build argument that is a reference pasted in quotes is refused, not given to the build as text', async () => {
    secretsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);

    await expect(
        secretsDeploy(await secretsMachine(workspace), { APP_ENV: 'production' }, { build: { method: 'dockerfile', args: { SITE_KEY: "'bao://secret/shop#site'" } } }),
    ).rejects.toThrow('SITE_KEY has spaces or quotes around a secret reference. Take them out, so it reads like bao://secret/shop#DB_PASSWORD.');
    expect(secretsSent()).toEqual([]);
});

/** A resolver that counts its lookups of OpenBao's host, each taking `takes` seconds on the app's clock. */
class CountingResolver extends HostResolver {
    lookups = 0;

    constructor(public takes = 0) {
        super();
    }

    protected override async addresses(host: string): Promise<string[]> {
        if (host === 'bao.example.com') {
            this.lookups++;
            if (this.takes > 0) {
                travelMs(Math.round(this.takes * 1000));
            }
        }

        return ['93.184.215.14'];
    }
}

function countingResolver(takes = 0): CountingResolver {
    const resolver = new CountingResolver(takes);
    app.instance(HostResolver.KEY, resolver);

    return resolver;
}

test('a deploy looks OpenBao’s host up once, however many calls it makes', async () => {
    const bao = secretsBao();
    bao.secrets['secret/data/web'] = { KEY: 'value-the-panel-never-sees' };
    bao.secrets['secret/data/api'] = { KEY: 'value-the-panel-never-sees' };
    const resolver = countingResolver();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace, APPROLE);

    await secretsDeploy(await secretsMachine(workspace), { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD', WEB: 'bao://secret/web#KEY', API: 'bao://secret/api#KEY' });

    // The sign-in, each secret's version and wrapped read, and the revoke, all pinned to one lookup.
    expect(bao.called()).toHaveLength(8);
    expect(resolver.lookups).toBe(1);
    expect(secretsSent()).toHaveLength(1);
});

test('a lookup of OpenBao’s host that ends after the deadline refuses the deploy before anything is sent', async () => {
    const bao = secretsBao();
    const resolver = countingResolver(OpenBaoClient.DEADLINE + 5);
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await secretsAccount(workspace);
    freezeTime();

    await expect(secretsDeploy(await secretsMachine(workspace), { DB_PASSWORD: 'bao://secret/shop#DB_PASSWORD' })).rejects.toThrow(
        'The secrets for this deploy couldn’t be fetched from OpenBao (bao.example.com). OpenBao took longer than 20 seconds in all to answer for this deploy. Check it’s answering quickly, then deploy again.',
    );

    expect(resolver.lookups).toBe(1);
    expect(bao.calls).toEqual([]);
    expect((await DaemonJob.query().sole()).state).toBe('refused');
    expect(secretsSent()).toEqual([]);
});

test('no lookup of OpenBao’s host is started once the deadline has passed', async () => {
    const bao = secretsBao();
    const resolver = countingResolver();

    const failed = await new OpenBaoClient('https://bao.example.com:8200', FakeOpenBao.TOKEN)
        .quick(0)
        .wrapped('secret/data/shop', SecretReferences.WRAP_TTL)
        .then(
            () => null,
            (e: unknown) => e,
        );
    expect(failed).toBeInstanceOf(IntegrationFailed);
    expect((failed as IntegrationFailed).message).toContain('OpenBao took longer than 20 seconds in all to answer for this deploy.');

    expect(resolver.lookups).toBe(0);
    expect(bao.calls).toEqual([]);
});

/** The machine's scan lists the app's container, so its page opens. */
async function shopScanned(machine: Machine): Promise<void> {
    await machine.forceFill({ inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services: [
        { key: 'docker:shop00000001', name: 'serveros-shop-0123456789ab', kind: 'container', manager: 'docker', status: 'running', ports: [], confidence: 90, details: { managed: 'true' } },
    ] } }).save();
}

test('the app’s page says which secret changed', async () => {
    const [bao, workspace, , machine] = await rotatingApp();
    await shopScanned(machine);
    const owner = await ownerOf(workspace);
    const page = async () => (await actingAs(owner).get(`${workspace.url()}/machines/${machine.id}/services/app:shop`)).assertOk();

    (await page()).assertInertia((p) => p.component('workspace/ServiceShow').where('app.secrets', { newer: [], gone: [], account: 'bao.example.com' }));

    bao.versions[SHOP] = 4;
    await secretsCheck();
    (await page()).assertInertia((p) => p.where('app.secrets.newer', ['secret/shop']));

    // Its newest version deleted or destroyed, or the secret gone: each said on the page too, by the one row for all three.
    const breaks: Record<string, () => void> = {
        deleted: () => void (bao.deleted = { [SHOP]: '2026-12-07T09:00:00Z' }),
        destroyed: () => void (bao.destroyed = [SHOP]),
        missing: () => void (bao.versions = {}),
    };
    for (const [reason, broken] of Object.entries(breaks)) {
        broken();
        await secretsCheck();
        (await page()).assertInertia((p) => p.where('app.secrets', { newer: [], gone: ['secret/shop'], account: 'bao.example.com' }));
        expect((await saidOf('secret.unreadable')).at(-1)?.reason).toBe(reason);
        [bao.versions, bao.deleted, bao.destroyed] = [{ [SHOP]: 4 }, {}, []];
        await secretsCheck();
        (await page()).assertInertia((p) => p.where('app.secrets.gone', []));
    }

    // Rolled back, even to the same release: what's kept is about the deploy, not the rollback, so nothing to say about it.
    const rollback = (at: number) => DaemonJob.query().create({
        id: randomUUID(), machine_id: machine.id, user_id: workspace.owner_id, service: 'shop', log: [],
        kind: 'rollback', state: 'succeeded', command: { job: { type: 'rollback', service: 'shop', release: 'a'.repeat(40) } },
        created_at: now().addSeconds(at), finished_at: now().addSeconds(at),
    });
    await rollback(1);
    (await page()).assertInertia((p) => p.where('app.secrets.newer', []));

    // An app without a bao:// setting has nothing to say.
    const plain = await secretsDeploy(machine, { APP_ENV: 'production' }, { commit: 'b'.repeat(40) });
    await plain.forceFill({ state: 'succeeded', finished_at: now().addSeconds(2) }).save();
    (await page()).assertInertia((p) => p.where('app.secrets', null));

    // Rolled back to the release that reads OpenBao: the card is back, from the live release's settings.
    await rollback(3);
    (await page()).assertInertia((p) => p.where('app.secrets.account', 'bao.example.com'));
});

test('the app’s page doesn’t look up the live release when the workspace has no OpenBao', async () => {
    secretsBao();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await secretsMachine(workspace);
    await shopScanned(machine);
    // Without OpenBao, bao://… is a plain value: nothing on the page is about it.
    await shopDeployed(machine);
    const owner = await ownerOf(workspace);
    const lookup = vi.spyOn(AppNodes, 'liveRelease');
    const page = async () => (await actingAs(owner).get(`${workspace.url()}/machines/${machine.id}/services/app:shop`)).assertOk();
    try {
        (await page()).assertInertia((p) => p.component('workspace/ServiceShow').where('app.secrets', null));
        const without = lookup.mock.calls.length;
        lookup.mockClear();

        await secretsAccount(workspace);
        await page();
        expect(lookup.mock.calls.length).toBe(without + 1);
    } finally {
        lookup.mockRestore();
    }
});
