/** tests/Feature/Integrations/R2StorageTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { BackupDestination } from '@/server/models/BackupDestination';
import { Integration } from '@/server/models/Integration';
import { IntegrationBucket } from '@/server/models/IntegrationBucket';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, get, type TestResponse } from '@tests/harness';
import { matchArray } from '@tests/harness/matchArray';
import { FakeCloudflare } from '@tests/Support/FakeCloudflare';
import { FakeR2 } from '@tests/Support/FakeR2';
import { deferredOnly } from './devnet.helpers';

type Row = Record<string, unknown>;

let cloudflare: FakeCloudflare;
let r2: FakeR2;

beforeEach(() => {
    app.instance('sleep', { usleep: () => undefined });
    cloudflare = new FakeCloudflare();
    r2 = FakeR2.install(cloudflare);
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(): Promise<string[]> {
                return ['172.66.0.10'];
            }
        })(),
    );
});

const owner = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function r2Workspace(slug = 'acme'): Promise<Workspace> {
    return WorkspaceFactory.new().create({ slug });
}

async function r2Connect(workspace: Workspace, body: Row = { credentials: { token: FakeR2.TOKEN, account_id: '' } }, as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? (await owner(workspace)))
        .from(workspace.url('/integrations'))
        .post(workspace.url('/integrations/connect/r2'), body);
}

async function r2Account(workspace: Workspace, token = FakeR2.TOKEN): Promise<Integration> {
    const credentials = { token, account_id: FakeR2.ACCOUNT };

    return workspace.integrations().create({
        provider: 'r2',
        label: 'Acme',
        credentials,
        fingerprint: Integration.fingerprintOf('r2', credentials),
        meta: { account: 'Acme', account_id: FakeR2.ACCOUNT },
        status: Integration.CONNECTED,
        last_checked_at: now(),
        created_by: workspace.owner_id,
    });
}

async function r2SetUp(workspace: Workspace, integration: Integration, choices: Row = {}): Promise<TestResponse> {
    return actingAs(await owner(workspace))
        .from(workspace.url('/integrations/' + integration.id))
        .post(workspace.url('/integrations/' + integration.id + '/storage'), choices);
}

async function r2AccountProps(workspace: Workspace, integration: Integration): Promise<Row> {
    const me = await owner(workspace);
    const url = workspace.url('/integrations/' + integration.id);
    const response = (await actingAs(me).get(url)).assertOk();

    return (await deferredOnly(me, url, response)).account as Row;
}

const pageProps = async (url: string): Promise<Row> => (await get(url)).inertiaPage().props as Row;

test('connecting finds the account the token reaches R2 in, keeps it with the token and never shows the token', async () => {
    const workspace = await r2Workspace();

    (await r2Connect(workspace)).assertSessionHasNoErrors().assertRedirect();

    const integration = await Integration.query().sole();
    expect(integration.label).toBe('Acme');
    expect(integration.credentials).toEqual({ token: FakeR2.TOKEN, account_id: FakeR2.ACCOUNT });
    expect(integration.meta).toEqual({ account: 'Acme', account_id: FakeR2.ACCOUNT });
    expect(r2.called()).toEqual(['GET accounts', 'GET accounts/' + FakeR2.ACCOUNT + '/r2/buckets']);
    expect(JSON.stringify(await Activity.query().get())).not.toContain(FakeR2.TOKEN);
    expect(JSON.stringify((await get(workspace.url('/integrations/' + integration.id))).inertiaPage())).not.toContain(FakeR2.TOKEN);
});

test('a token that can’t use R2, a turned down token and one that reaches R2 in two accounts are told what to do', async () => {
    const workspace = await r2Workspace();

    r2.token('fake-r2-token-without-r2-access', null, false);
    (await r2Connect(workspace, { credentials: { token: 'fake-r2-token-without-r2-access' } })).assertSessionHasErrors({
        'credentials.token': 'Cloudflare says this token isn’t allowed to do that. Give it Account › Workers R2 Storage › Edit.',
    });

    (await r2Connect(workspace, { credentials: { token: 'fake-r2-token-nobody-knows-about' } })).assertSessionHasErrors({
        'credentials.token': 'Cloudflare turned the token down. Check it’s copied in full and hasn’t been deleted.',
    });

    r2.token('fake-r2-token-for-two-accounts', { [FakeR2.ACCOUNT]: 'Acme', cd34cd34cd34cd34cd34cd34cd34cd34: 'Acme EU' });
    (await r2Connect(workspace, { credentials: { token: 'fake-r2-token-for-two-accounts' } })).assertSessionHasErrors({
        'credentials.account_id': 'This token reaches R2 in Acme, Acme EU. Fill in the account ID to pick one.',
    });
    (await r2Connect(workspace, { credentials: { token: 'fake-r2-token-for-two-accounts', account_id: 'cd34cd34cd34cd34cd34cd34cd34cd34' } })).assertSessionHasNoErrors();
    expect(((await Integration.query().sole()).credentials as Row).account_id).toBe('cd34cd34cd34cd34cd34cd34cd34cd34');

    r2.failNext('GET', 'accounts/' + FakeR2.ACCOUNT + '/r2/buckets', 403, FakeCloudflare.error(10042, 'Please enable R2 through the Cloudflare Dashboard.'));
    (await r2Connect(await r2Workspace('other'))).assertSessionHasErrors({
        'credentials.token': 'R2 isn’t turned on for this Cloudflare account yet. Open R2 in the Cloudflare dashboard and turn it on first.',
    });
});

test('a connected Cloudflare account’s token can be used for R2', async () => {
    const workspace = await r2Workspace();
    r2.token(FakeCloudflare.TOKEN);
    cloudflare.zone('acme.dev');
    (await actingAs(await owner(workspace)).post(workspace.url('/integrations/connect/cloudflare'), { credentials: { token: FakeCloudflare.TOKEN } })).assertSessionHasNoErrors();
    const cf = await Integration.query().where('provider', 'cloudflare').sole();

    const providers = (await pageProps(workspace.url('/integrations'))).providers as Record<string, Row>;
    expect(providers.r2.reuse).toEqual({ provider: 'Cloudflare', accounts: [{ id: cf.id, label: 'Acme' }] });
    expect(providers.cloudflare).not.toHaveProperty('reuse');

    (await r2Connect(workspace, { from: cf.id, credentials: { account_id: '' } })).assertSessionHasNoErrors();

    const integration = await Integration.query().where('provider', 'r2').sole();
    expect(integration.credentials).toEqual({ token: FakeCloudflare.TOKEN, account_id: FakeR2.ACCOUNT });
    expect(integration.fingerprint).not.toBe(cf.fingerprint);

    const other = await r2Workspace('other');
    (await r2Connect(other, { from: cf.id, credentials: [] }, await owner(other))).assertSessionHasErrors('from');
});

test('a Cloudflare token without R2 says so when it’s reused', async () => {
    const workspace = await r2Workspace();
    r2.token(FakeCloudflare.TOKEN, null, false);
    const cf = await workspace.integrations().create({
        provider: 'cloudflare',
        label: 'Acme',
        credentials: { token: FakeCloudflare.TOKEN },
        fingerprint: Integration.fingerprintOf('cloudflare', { token: FakeCloudflare.TOKEN }),
        meta: { zones: 1 },
        status: Integration.CONNECTED,
    });

    (await r2Connect(workspace, { from: cf.id, credentials: [] })).assertSessionHasErrors({
        'credentials.token': 'Cloudflare says this token isn’t allowed to do that. Give it Account › Workers R2 Storage › Edit.',
    });
    expect(await Integration.query().where('provider', 'r2').count()).toBe(0);
});

test('setting up backups makes an R2 bucket, its lifecycle rules and an account token for just that bucket', async () => {
    const workspace = await r2Workspace();
    const integration = await r2Account(workspace);
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1' });

    (await r2SetUp(workspace, integration, { keep_days: 30, location: 'weur', jurisdiction: 'eu', machines: [web.id], name: 'Off-site' })).assertSessionHasNoErrors();

    const account = FakeR2.ACCOUNT;
    const create = r2.calls.find((c) => c.method === 'POST' && c.path === `accounts/${account}/r2/buckets`)!;
    expect(create.body).toEqual({ name: 'serveros-acme-backups', locationHint: 'weur', storageClass: 'Standard' });
    expect(create.jurisdiction).toBe('eu');
    expect(r2.lifecycle['eu/serveros-acme-backups']).toEqual([
        { id: 'serveros-abort-uploads', enabled: true, conditions: { prefix: '' }, abortMultipartUploadsTransition: { condition: { type: 'Age', maxAge: 604800 } } },
        { id: 'serveros-keep', enabled: true, conditions: { prefix: '' }, deleteObjectsTransition: { condition: { type: 'Age', maxAge: 2592000 } } },
    ]);

    const token = r2.madeToken()!;
    const tokenId = Object.keys(r2.made).at(-1)!;
    expect(token.kind).toBe('account');
    expect(token.name).toBe('ServerOS backups serveros-acme-backups');
    expect(token.policies).toEqual([
        {
            effect: 'allow',
            resources: { [`com.cloudflare.edge.r2.bucket.${account}_eu_serveros-acme-backups`]: '*' },
            permission_groups: [{ id: FakeR2.WRITE_GROUP }],
        },
    ]);
    expect(r2.calls.find((c) => c.path === `accounts/${account}/tokens/permission_groups`)!.query).toEqual({ name: 'Workers R2 Storage Bucket Item Write' });

    const destination = await BackupDestination.query().sole();
    expect(destination.name).toBe('Off-site');
    expect(destination.settings).toEqual({
        endpoint: `${account}.eu.r2.cloudflarestorage.com`,
        region: 'auto',
        bucket: 'serveros-acme-backups',
        access_key: tokenId,
        secret_key: crypto.createHash('sha256').update(token.value).digest('hex'),
        path_style: true,
        prefix: '',
    });
    expect(r2.uploads).toEqual([{ key: tokenId, path: '/serveros-acme-backups/.serveros-check' }]);
    matchArray(await IntegrationBucket.query().sole(), { jurisdiction: 'eu', location: 'weur', key_id: tokenId, key_kind: 'account', keep_days: 30, state: 'ready' });
    expect((await web.fresh())!.backup_destination_id).toBe(destination.id);
    expect(JSON.stringify(await Activity.query().get())).not.toContain(token.value);
});

test('a token that can only make user tokens makes one of those, and it’s deleted the same way', async () => {
    const workspace = await r2Workspace();
    r2.token(FakeR2.TOKEN, null, true, ['user']);
    const integration = await r2Account(workspace);

    (await r2SetUp(workspace, integration)).assertSessionHasNoErrors();
    const bucket = await IntegrationBucket.query().sole();
    expect(bucket.key_kind).toBe('user');
    expect((r2.madeToken()!.policies[0] as Row).resources).toEqual({ ['com.cloudflare.edge.r2.bucket.' + FakeR2.ACCOUNT + '_default_serveros-acme-backups']: '*' });

    (await actingAs(await owner(workspace)).delete(workspace.url('/integrations/' + integration.id), { choices: ['keys'], confirm: 'Acme' })).assertSessionHasNoErrors();
    expect(r2.made).toEqual({});
    expect(r2.called()).toContain('DELETE user/tokens/' + bucket.key_id);
    expect(r2.buckets).toHaveProperty(['default/serveros-acme-backups']);
});

test('when the token can’t make tokens the bucket waits for a key someone pastes, which is checked first', async () => {
    const workspace = await r2Workspace();
    r2.token(FakeR2.TOKEN, null, true, []);
    const integration = await r2Account(workspace);
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1' });

    (await r2SetUp(workspace, integration, { machines: [web.id] })).assertSessionHasNoErrors().assertInertiaFlash('toast.message', 'Made serveros-acme-backups. Add an access key for it to finish.');

    const bucket = await IntegrationBucket.query().sole();
    expect(bucket.state).toBe('needs_keys');
    expect(await BackupDestination.query().count()).toBe(0);
    expect(((await r2AccountProps(workspace, integration)).buckets as Row[])[0].keysHelp).toContain('R2 › Manage API tokens');

    const keys = async (access: string) =>
        actingAs(await owner(workspace)).post(workspace.url(`/integrations/${integration.id}/storage/${bucket.id}/keys`), {
            access_key: access,
            secret_key: 'fake-r2-pasted-secret-for-tests',
        });
    (await keys('fakepastedaccesskeyunknown')).assertSessionHasErrors({ secret_key: 'Those keys were turned down. Check the access key and secret.' });
    expect(await BackupDestination.query().count()).toBe(0);

    r2.pastedKey('fakepastedaccesskeyforbucket', 'serveros-acme-backups');
    (await keys('fakepastedaccesskeyforbucket')).assertSessionHasNoErrors();

    const destination = await BackupDestination.query().sole();
    matchArray(await bucket.fresh(), { state: 'ready', key_id: null, backup_destination_id: destination.id, pending: null });
    expect((destination.settings as Row).access_key).toBe('fakepastedaccesskeyforbucket');
    expect((await web.fresh())!.backup_destination_id).toBe(destination.id);
    expect(ActivityLine.describe(await Activity.query().where('action', 'integration.storage_keys').sole(), true).verb).toBe('added an access key for the bucket');

    const page = await pageProps(workspace.url('/integrations/' + integration.id));
    expect(page.disconnectChoices).toEqual([]);
});

test('usage comes from the GraphQL storage dataset, with the jurisdiction in the bucket name, and the cost is an estimate', async () => {
    config({ 'services.r2.price_per_gb_month': 0.015 });
    const workspace = await r2Workspace();
    const integration = await r2Account(workspace);
    (await r2SetUp(workspace, integration, { jurisdiction: 'eu' })).assertSessionHasNoErrors();
    r2.storage['eu_serveros-acme-backups'] = { objectCount: 42, payloadSize: 120_000_000_000, metadataSize: 50_000 };

    const props = await r2AccountProps(workspace, integration);
    const bucket = (props.buckets as Row[])[0];

    matchArray(bucket.usage, { bytes: 120_000_050_000, files: 42 });
    expect(bucket.cost).toBe('$1.80');
    expect(props.price).toBe('$0.015 per GB a month');
    expect((props.options as Row[]).map((o) => o.key)).toEqual(['location', 'jurisdiction']);
    matchArray((r2.bodyOf('POST', 'graphql') as Row).variables, { accountTag: FakeR2.ACCOUNT, bucketName: 'eu_serveros-acme-backups' });
});

test('a token without Account Analytics says how to see the size', async () => {
    const workspace = await r2Workspace();
    r2.token(FakeR2.TOKEN, null, true, ['account', 'user'], false);
    const integration = await r2Account(workspace);
    (await r2SetUp(workspace, integration)).assertSessionHasNoErrors();

    const bucket = ((await r2AccountProps(workspace, integration)).buckets as Row[])[0];

    expect(bucket.usage).toBeNull();
    expect(bucket.usageError).toBe('Give the token Account › Account Analytics › Read to see how much is stored here.');
});

test('a bucket name already in the account gets a number, and a clash on create picks another', async () => {
    const workspace = await r2Workspace();
    const integration = await r2Account(workspace);
    r2.bucket('serveros-acme-backups');
    r2.failNext('POST', 'accounts/' + FakeR2.ACCOUNT + '/r2/buckets', 409, FakeCloudflare.error(10004, 'The bucket you tried to create already exists, and you own it.'));

    (await r2SetUp(workspace, integration)).assertSessionHasNoErrors();

    const names = r2.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/r2/buckets')).map((c) => (c.body as Row).name);
    expect(names[0]).toBe('serveros-acme-backups-2');
    expect(names[1]).toMatch(/^serveros-acme-backups-[a-z0-9]{5}$/);
    expect((await IntegrationBucket.query().sole()).bucket).toBe(names[1]);
});

test('disconnecting with the keys ticked deletes the account token ServerOS made and leaves the bucket', async () => {
    const workspace = await r2Workspace();
    const integration = await r2Account(workspace);
    (await r2SetUp(workspace, integration)).assertSessionHasNoErrors();
    const bucket = await IntegrationBucket.query().sole();

    (await actingAs(await owner(workspace)).delete(workspace.url('/integrations/' + integration.id), { choices: ['keys'], confirm: 'Acme' }))
        .assertRedirect()
        .assertInertiaFlash('toast.message', 'Disconnected Acme and deleted 1 key ServerOS made. The buckets and backups stay at Cloudflare R2.');

    expect(r2.called()).toContain('DELETE accounts/' + FakeR2.ACCOUNT + '/tokens/' + bucket.key_id);
    expect(r2.made).toEqual({});
    expect(r2.buckets).toHaveProperty(['default/serveros-acme-backups']);
    expect(await BackupDestination.query().count()).toBe(0);
});
