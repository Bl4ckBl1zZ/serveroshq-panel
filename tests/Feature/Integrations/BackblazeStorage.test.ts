/** tests/Feature/Integrations/BackblazeStorageTest.php */
import { beforeEach, expect, test } from 'vitest';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { BackupDestination } from '@/server/models/BackupDestination';
import { Integration } from '@/server/models/Integration';
import { IntegrationBucket } from '@/server/models/IntegrationBucket';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, del, get, post, put, travel, type TestResponse } from '@tests/harness';
import { matchArray } from '@tests/harness/matchArray';
import { FakeB2 } from '@tests/Support/FakeB2';
import { deferredOnly } from './devnet.helpers';

type Row = Record<string, unknown>;

let b2: FakeB2;

function resolveTo(addresses: string[]): void {
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(): Promise<string[]> {
                return addresses;
            }
        })(),
    );
}

beforeEach(() => {
    app.instance('sleep', { usleep: () => undefined });
    b2 = FakeB2.install();
    resolveTo(['104.153.233.177']);
});

const owner = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;
const only = async (machine: Machine): Promise<Row> => {
    const fresh = (await machine.fresh())!;

    return { backup_destination_id: fresh.backup_destination_id, backup_schedule: fresh.backup_schedule };
};
const pageProps = async (url: string): Promise<Row> => (await get(url)).inertiaPage().props as Row;

async function b2Workspace(slug = 'acme'): Promise<Workspace> {
    return WorkspaceFactory.new().create({ slug });
}

async function b2Connect(workspace: Workspace, credentials: Row = { key_id: FakeB2.KEY_ID, application_key: FakeB2.KEY }, as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? (await owner(workspace)))
        .from(workspace.url('/integrations'))
        .post(workspace.url('/integrations/connect/backblaze'), { credentials });
}

async function b2Account(workspace: Workspace, missing = ''): Promise<Integration> {
    const credentials = { key_id: FakeB2.KEY_ID, application_key: FakeB2.KEY };

    return workspace.integrations().create({
        provider: 'backblaze',
        label: 'Backblaze B2',
        credentials,
        fingerprint: Integration.fingerprintOf('backblaze', credentials),
        meta: { account_id: FakeB2.ACCOUNT, region: FakeB2.REGION, missing },
        status: Integration.CONNECTED,
        last_checked_at: now(),
        created_by: workspace.owner_id,
    });
}

async function b2SetUp(workspace: Workspace, integration: Integration, choices: Row = {}, as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? (await owner(workspace)))
        .from(workspace.url('/integrations/' + integration.id))
        .post(workspace.url('/integrations/' + integration.id + '/storage'), choices);
}

async function b2AccountProps(workspace: Workspace, integration: Integration): Promise<Row> {
    const me = await owner(workspace);
    const url = workspace.url('/integrations/' + integration.id);
    const response = (await actingAs(me).get(url)).assertOk();

    return (await deferredOnly(me, url, response)).account as Row;
}

test('connecting checks the key with Backblaze, keeps it encrypted and opens the account ready to set up backups', async () => {
    const workspace = await b2Workspace();

    (await b2Connect(workspace)).assertSessionHasNoErrors().assertRedirect();

    const integration = await Integration.query().sole();
    expect(integration.provider).toBe('backblaze');
    matchArray(integration.meta, { account_id: FakeB2.ACCOUNT, region: FakeB2.REGION, missing: '' });
    expect(String(integration.getRawOriginal('credentials'))).not.toContain(FakeB2.KEY);
    expect(b2.called()).toEqual(['GET b2_authorize_account']);
    expect(JSON.stringify(await Activity.query().get())).not.toContain(FakeB2.KEY);

    const page = (await get(workspace.url('/integrations/' + integration.id))).assertOk();
    const props = page.inertiaPage().props as Record<string, Row>;
    expect(JSON.stringify(page.inertiaPage())).not.toContain(FakeB2.KEY);
    expect((props.provider.capabilities as Row[])[0].key).toBe('backup_storage');
    expect(props.integration.summary).toBe('No bucket set up yet');
});

test('the connect redirect opens the set up dialog', async () => {
    const workspace = await b2Workspace();

    const response = await b2Connect(workspace);

    expect(response.headers.get('Location')).toBe(workspace.url('/integrations/' + (await Integration.query().sole()).id + '?setup'));
});

test('a wrong key, a key for one bucket and a key without writeKeys are turned down with words', async () => {
    const workspace = await b2Workspace();

    (await b2Connect(workspace, { key_id: FakeB2.KEY_ID, application_key: 'fake-b2-wrong-key-for-tests' })).assertSessionHasErrors({
        'credentials.application_key': 'Backblaze turned the key down. Check the key ID and the application key are copied in full and the key hasn’t been deleted.',
    });

    b2.bucket('photos');
    const one = b2.accountKey('fakeb2onebucket', ['listBuckets', 'writeFiles'], [Object.keys(b2.buckets)[0]]);
    (await b2Connect(workspace, { key_id: 'fakeb2onebucket', application_key: one })).assertSessionHasErrors({
        'credentials.application_key': 'This key only reaches photos. Use the master key or a key for all buckets, so ServerOS can make a bucket for backups.',
    });

    const read = b2.accountKey('fakeb2readonly', ['listBuckets', 'listFiles', 'readFiles']);
    (await b2Connect(workspace, { key_id: 'fakeb2readonly', application_key: read })).assertSessionHasErrors({
        'credentials.application_key': 'This key can’t writeBuckets, writeKeys. Use the master key, or a key with Read and Write for all buckets.',
    });

    expect(await Integration.query().count()).toBe(0);
});

test('setting up backups makes a private bucket, a key that can only write there, and the destination, and sends the chosen machines there', async () => {
    const workspace = await b2Workspace();
    const integration = await b2Account(workspace);
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1', backup_schedule: 'off' });
    const db = await MachineFactory.new().for(workspace).create({ name: 'db-1', backup_schedule: 'weekly' });
    const spare = await MachineFactory.new().for(workspace).create({ name: 'spare-1' });

    (await b2SetUp(workspace, integration, { machines: [web.id, db.id], schedule: 'daily' }))
        .assertSessionHasNoErrors()
        .assertRedirect()
        .assertInertiaFlash('toast.message', 'Backups go to serveros-acme-backups now. A test upload went through.');

    const made = b2.bucketNamed('serveros-acme-backups') as Row;
    expect(made).not.toBeNull();
    expect(b2.bodyOf('b2_create_bucket')).toEqual({
        accountId: FakeB2.ACCOUNT,
        bucketName: 'serveros-acme-backups',
        bucketType: 'allPrivate',
        bucketInfo: { 'managed-by': 'ServerOS' },
        lifecycleRules: [{ fileNamePrefix: '', daysFromUploadingToHiding: null, daysFromHidingToDeleting: 1 }],
    });
    expect(b2.bodyOf('b2_create_key')).toEqual({
        accountId: FakeB2.ACCOUNT,
        capabilities: ['writeFiles'],
        keyName: 'serveros-serveros-acme-backups',
        bucketIds: [made.bucketId],
    });

    const key = b2.madeKey()!;
    const keyId = Object.keys(b2.keys).find((id) => b2.keys[id] === key)!;
    const bucket = await IntegrationBucket.query().sole();
    const destination = await BackupDestination.query().sole();
    matchArray(bucket, {
        bucket: 'serveros-acme-backups',
        bucket_id: made.bucketId,
        endpoint: 's3.us-west-004.backblazeb2.com',
        region: 'us-west-004',
        key_id: keyId,
        key_kind: 'b2',
        state: 'ready',
        pending: null,
    });
    expect(bucket.backup_destination_id).toBe(destination.id);
    expect(destination.name).toBe('Backblaze B2');
    expect(destination.status).toBe('ready');
    expect(destination.settings).toEqual({
        endpoint: 's3.us-west-004.backblazeb2.com',
        region: 'us-west-004',
        bucket: 'serveros-acme-backups',
        access_key: keyId,
        secret_key: key.key,
        path_style: false,
        prefix: '',
    });
    expect(String(destination.getRawOriginal('settings'))).not.toContain(key.key);
    expect(b2.uploads).toEqual([{ key: keyId, bucket: 'serveros-acme-backups', path: '/.serveros-check' }]);
    expect(await only(web)).toEqual({ backup_destination_id: destination.id, backup_schedule: 'daily' });
    expect(await only(db)).toEqual({ backup_destination_id: destination.id, backup_schedule: 'weekly' });
    expect((await spare.fresh())!.backup_destination_id).toBeNull();

    const setup = await Activity.query().where('action', 'integration.storage_setup').sole();
    expect(setup.subject).toBe('serveros-acme-backups');
    matchArray(setup.meta, { provider: 'Backblaze B2', ok: true, machines: 2 });
    expect(ActivityLine.describe(setup, true).verb).toBe('set up backups in the bucket');
    expect(((await Activity.query().where('action', 'backups.schedule').pluck('subject')) as string[]).sort()).toEqual(['db-1', 'web-1']);
    expect(JSON.stringify(await Activity.query().get())).not.toContain(key.key);
});

test('a name the account has already gets a number, and one another account has gets a random end', async () => {
    const workspace = await b2Workspace();
    const integration = await b2Account(workspace);
    b2.bucket('serveros-acme-backups');
    b2.bucket('serveros-acme-backups-2', false);

    (await b2SetUp(workspace, integration)).assertSessionHasNoErrors();

    const name = (await IntegrationBucket.query().sole()).bucket as string;
    expect(b2.bodyOf('b2_list_buckets')).toEqual({ accountId: FakeB2.ACCOUNT });
    expect(name.startsWith('serveros-acme-backups-')).toBe(true);
    expect(name).not.toBe('serveros-acme-backups-2');
    expect(name).toMatch(/^serveros-acme-backups-[a-z0-9]{5}$/);
    expect(b2.calls.filter((c) => c.path === 'b2_create_bucket').map((c) => (c.body as Row).bucketName)).toEqual(['serveros-acme-backups-2', name]);
});

test('how long backups stay is set as a lifecycle rule, at set up and later', async () => {
    const workspace = await b2Workspace();
    const integration = await b2Account(workspace);

    (await b2SetUp(workspace, integration, { keep_days: 90 })).assertSessionHasNoErrors();
    const bucket = await IntegrationBucket.query().sole();
    expect((b2.bodyOf('b2_create_bucket') as Row).lifecycleRules).toEqual([{ fileNamePrefix: '', daysFromUploadingToHiding: 90, daysFromHidingToDeleting: 1 }]);
    expect(bucket.keep_days).toBe(90);

    const url = workspace.url(`/integrations/${integration.id}/storage/${bucket.id}`);
    (await put(url, { keep_days: 30 })).assertSessionHasNoErrors();
    expect(b2.bodyOf('b2_update_bucket')).toEqual({
        accountId: FakeB2.ACCOUNT,
        bucketId: bucket.bucket_id,
        lifecycleRules: [{ fileNamePrefix: '', daysFromUploadingToHiding: 30, daysFromHidingToDeleting: 1 }],
    });
    expect((await bucket.fresh())!.keep_days).toBe(30);
    expect(ActivityLine.describe(await Activity.query().where('action', 'integration.storage_retention').sole(), true).after).toBe('to 30 days');

    (await put(url, { keep_days: null })).assertSessionHasNoErrors();
    expect(((b2.bodyOf('b2_update_bucket') as Row).lifecycleRules as Row[])[0].daysFromUploadingToHiding).toBeNull();
    expect((await bucket.fresh())!.keep_days).toBeNull();

    (await put(url, { keep_days: 45 })).assertSessionHasErrors('keep_days');

    b2.failNext('b2_update_bucket', 401, FakeB2.error(401, 'unauthorized', 'nope'));
    (await put(url, { keep_days: 365 })).assertSessionHasErrors({
        keep_days: 'Backblaze says this key isn’t allowed to do that. Use the master key, or a key for all buckets with listBuckets, writeBuckets, writeKeys, deleteKeys and listFiles.',
    });
    expect((await bucket.fresh())!.keep_days).toBeNull();
});

test('choosing machines later sends exactly those there, and the ones left out stop', async () => {
    const workspace = await b2Workspace();
    const integration = await b2Account(workspace);
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    const db = await MachineFactory.new().for(workspace).create({ name: 'db-1' });
    (await b2SetUp(workspace, integration, { machines: [web.id] })).assertSessionHasNoErrors();
    const bucket = await IntegrationBucket.query().sole();

    (await put(workspace.url(`/integrations/${integration.id}/storage/${bucket.id}`), { machines: [db.id], schedule: 'weekly' })).assertSessionHasNoErrors();

    expect(await only(web)).toEqual({ backup_destination_id: null, backup_schedule: 'off' });
    expect(await only(db)).toEqual({ backup_destination_id: bucket.backup_destination_id, backup_schedule: 'weekly' });

    const other = await MachineFactory.new()
        .for(await b2Workspace('other'))
        .create();
    (await put(workspace.url(`/integrations/${integration.id}/storage/${bucket.id}`), { machines: [other.id] })).assertSessionHasErrors('machines.0');
});

test('the account page shows each bucket’s size, file count and an estimated monthly cost', async () => {
    config({ 'services.backblaze.price_per_tb_month': 6.95 });
    const workspace = await b2Workspace();
    const integration = await b2Account(workspace);
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    (await b2SetUp(workspace, integration, { machines: [web.id] })).assertSessionHasNoErrors();
    const bucket = await IntegrationBucket.query().sole();
    b2.file(bucket.bucket_id as string, 'acme/web-1/db/1/data.tar.zst', 60_000_000_000);
    b2.file(bucket.bucket_id as string, 'acme/web-1/db/1/manifest.json', 2_000);
    b2.file(bucket.bucket_id as string, 'acme/web-1/db/0/data.tar.zst', 0, 'hide');

    let props = await b2AccountProps(workspace, integration);
    let first = (props.buckets as Row[])[0];

    matchArray(first, {
        name: 'serveros-acme-backups',
        state: 'ready',
        keepDays: null,
        keyMade: true,
        machines: [{ id: web.id, name: 'web-1', schedule: 'daily' }],
        cost: '$0.42',
        usageError: null,
    });
    matchArray(first.usage, { bytes: 60_000_002_000, files: 2, more: false });
    expect(props.price).toBe('$6.95 per TB a month');
    expect(props.suggestedName).toBe('serveros-acme-backups');
    expect(props.keepOptions).toEqual([30, 90, 180, 365]);
    expect(props.notes).toEqual([]);
    expect(b2.bodyOf('b2_list_file_versions')).toEqual({ bucketId: bucket.bucket_id, maxFileCount: '1000' });

    const calls = b2.calls.length;
    await b2AccountProps(workspace, integration);
    expect(b2.calls.length).toBe(calls);

    travel(2).hours();
    b2.failNext('b2_list_file_versions', 401, FakeB2.error(401, 'unauthorized', 'nope'));
    props = await b2AccountProps(workspace, integration);
    first = (props.buckets as Row[])[0];
    expect((first.usage as Row).bytes).toBe(60_000_002_000);
    expect(String(first.usageError).startsWith('Backblaze says this key isn’t allowed')).toBe(true);
});

test('a key without listFiles or deleteKeys says what it can’t show or clean up', async () => {
    const workspace = await b2Workspace();
    const key = b2.accountKey('fakeb2fewcaps', ['listBuckets', 'writeBuckets', 'writeKeys']);

    (await b2Connect(workspace, { key_id: 'fakeb2fewcaps', application_key: key })).assertSessionHasNoErrors();
    const integration = await Integration.query().sole();

    expect((integration.meta as Row).missing).toBe('deleteKeys,listFiles');
    expect((await b2AccountProps(workspace, integration)).notes).toHaveLength(2);
});

test('when the key can’t be made the bucket is kept, and trying again carries on from it', async () => {
    const workspace = await b2Workspace();
    const integration = await b2Account(workspace);
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    b2.failNext('b2_create_key', 503);

    (await b2SetUp(workspace, integration, { machines: [web.id] })).assertSessionHasErrors('storage');

    const bucket = await IntegrationBucket.query().sole();
    expect(bucket.state).toBe('failed');
    expect(bucket.error).toBe('Backblaze isn’t answering properly right now. Try again in a few minutes.');
    expect((bucket.pending as Row).machines).toEqual([web.id]);
    expect(await BackupDestination.query().count()).toBe(0);
    expect(((await Activity.query().where('action', 'integration.storage_setup').sole()).meta as Row).ok).toBe(false);

    (await post(workspace.url(`/integrations/${integration.id}/storage/${bucket.id}/retry`))).assertSessionHasNoErrors();

    expect((await bucket.fresh())!.state).toBe('ready');
    expect((await web.fresh())!.backup_destination_id).toBe((await BackupDestination.query().sole()).id);
    expect(b2.calls.filter((c) => c.path === 'b2_create_bucket')).toHaveLength(1);
});

test('a test upload that doesn’t go through still sets it up, and says so', async () => {
    const workspace = await b2Workspace();
    const integration = await b2Account(workspace);
    resolveTo([]);

    (await b2SetUp(workspace, integration))
        .assertSessionHasNoErrors()
        .assertInertiaFlash('toast.type', 'error')
        .assertInertiaFlash(
            'toast.message',
            "The test upload didn’t go through yet: Couldn't reach s3.us-west-004.backblazeb2.com, or it points into a private network. Backups may fail until it does.",
        );

    expect((await IntegrationBucket.query().sole()).state).toBe('ready');
    expect(b2.uploads).toEqual([]);
});

test('disconnecting keeps the bucket, its key and the backups going unless the keys are ticked', async () => {
    const workspace = await b2Workspace();
    const integration = await b2Account(workspace);
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    (await b2SetUp(workspace, integration, { machines: [web.id] })).assertSessionHasNoErrors();
    const keyId = (await IntegrationBucket.query().sole()).key_id as string;

    const page = await pageProps(workspace.url('/integrations/' + integration.id));
    expect(page.dependents).toEqual(['web-1 backs up to serveros-acme-backups. It keeps backing up there after you disconnect, unless you also delete the keys ServerOS made.']);
    expect((page.disconnectChoices as Row[])[0].key).toBe('keys');

    (await del(workspace.url('/integrations/' + integration.id))).assertSessionHasErrors('confirm');
    (await del(workspace.url('/integrations/' + integration.id), { confirm: 'Backblaze B2' })).assertRedirect(workspace.url('/integrations'));

    const destination = await BackupDestination.query().sole();
    expect(await Integration.query().count()).toBe(0);
    expect(await IntegrationBucket.query().count()).toBe(0);
    expect(b2.keys).toHaveProperty([keyId]);
    expect(b2.bucketNamed('serveros-acme-backups')).not.toBeNull();
    expect((await web.fresh())!.backup_destination_id).toBe(destination.id);
    expect(b2.calls.filter((c) => c.path === 'b2_delete_key')).toHaveLength(0);
});

test('disconnecting with the keys ticked deletes only the keys ServerOS made and their destinations', async () => {
    const workspace = await b2Workspace();
    const integration = await b2Account(workspace);
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    (await b2SetUp(workspace, integration, { machines: [web.id] })).assertSessionHasNoErrors();
    const keyId = (await IntegrationBucket.query().sole()).key_id as string;

    (await del(workspace.url('/integrations/' + integration.id), { choices: ['keys'] })).assertSessionHasErrors('confirm');
    (await del(workspace.url('/integrations/' + integration.id), { choices: ['keys', 'buckets'], confirm: 'Backblaze B2' })).assertRedirect();

    expect(b2.keys).not.toHaveProperty([keyId]);
    expect(b2.keys).toHaveProperty([FakeB2.KEY_ID]);
    expect(b2.bodyOf('b2_delete_key')).toEqual({ applicationKeyId: keyId });
    expect(b2.bucketNamed('serveros-acme-backups')).not.toBeNull();
    expect(await BackupDestination.query().count()).toBe(0);
    expect((await web.fresh())!.backup_schedule).toBe('off');
    expect(b2.calls.map((c) => c.path).filter((p) => p.includes('delete_bucket') || p.includes('delete_file'))).toEqual([]);
    expect(((await Activity.query().where('action', 'integration.disconnect').sole()).meta as Row).also).toBe('keys');
});

test('removing the destination on the Backups page deletes the key ServerOS made and leaves the bucket', async () => {
    const workspace = await b2Workspace();
    const integration = await b2Account(workspace);
    (await b2SetUp(workspace, integration)).assertSessionHasNoErrors();
    const bucket = await IntegrationBucket.query().sole();

    (await del(workspace.url('/backup-destinations/' + bucket.backup_destination_id))).assertRedirect();

    expect(b2.keys).not.toHaveProperty([bucket.key_id as string]);
    expect(await IntegrationBucket.query().count()).toBe(0);
    expect(b2.bucketNamed('serveros-acme-backups')).not.toBeNull();
});

test('a key that can’t delete keys leaves the bucket recorded with what to do', async () => {
    const workspace = await b2Workspace();
    const integration = await b2Account(workspace);
    (await b2SetUp(workspace, integration)).assertSessionHasNoErrors();
    const bucket = await IntegrationBucket.query().sole();
    b2.failNext('b2_delete_key', 401, FakeB2.error(401, 'unauthorized', 'nope'));

    (await del(workspace.url('/backup-destinations/' + bucket.backup_destination_id))).assertRedirect();

    matchArray(await bucket.fresh(), { state: 'failed', backup_destination_id: null });
    expect(String((await bucket.fresh())!.error).startsWith('ServerOS couldn’t delete the key it made for this bucket')).toBe(true);
    expect(b2.keys).toHaveProperty([bucket.key_id as string]);
});

test('only people who manage machines can set up backups, and only in their workspace', async () => {
    const workspace = await b2Workspace();
    const integration = await b2Account(workspace);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    (await b2SetUp(workspace, integration, {}, viewer)).assertForbidden();
    const other = await b2Workspace('other');
    (await b2SetUp(other, integration, {}, await owner(other))).assertNotFound();

    expect(b2.calls).toEqual([]);
    expect(await IntegrationBucket.query().count()).toBe(0);
});

test('the Integrations row connects Backblaze, and the Backups page offers it', async () => {
    const workspace = await b2Workspace();

    const first = (await actingAs(await owner(workspace)).get(workspace.url('/integrations'))).inertiaPage().props as Row;
    const row = (first.integrations as Row[]).find((r) => r.key === 'backblaze')!;
    expect(row.action).toEqual({ label: 'Connect', connect: 'backblaze' });

    const integration = await b2Account(workspace);
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    (await b2SetUp(workspace, integration, { machines: [web.id] })).assertSessionHasNoErrors();

    const props = await pageProps(workspace.url('/integrations'));
    const connections = props.connections as Row[];
    expect((props.integrations as Row[]).find((r) => r.key === 'backblaze')!.action).toEqual({
        label: 'Manage',
        connect: 'backblaze',
        accounts: [{ id: integration.id, label: integration.label, href: '/integrations/' + integration.id }],
    });
    expect(connections.filter((c) => c.logo === 'backblaze')).toHaveLength(1);
    expect(connections.find((c) => c.logo === 'backblaze')!.detail).toBe('Backups of web-1');

    const backups = await pageProps(workspace.url('/backups'));
    matchArray(
        (backups.storage as Row[]).find((s) => s.key === 'backblaze'),
        {
            name: 'Backblaze B2',
            accounts: [{ id: integration.id, label: 'Backblaze B2', href: '/integrations/' + integration.id + '?setup' }],
            connect: '/integrations?connect=backblaze',
        },
    );
    expect((backups.destinations as Row[])[0].madeBy).toEqual({ label: 'Backblaze B2', provider: 'Backblaze B2', href: '/integrations/' + integration.id });
});
