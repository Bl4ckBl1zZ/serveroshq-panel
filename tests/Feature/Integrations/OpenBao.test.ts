/** tests/Feature/Integrations/OpenBaoTest.php */
import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { Http, type Request as ClientRequest } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { addAuthMountToOpenbaoIntegrations } from '@/server/db/migrations/2027_01_02_000000_add_auth_mount_to_openbao_integrations';
import { OpenBaoProvider } from '@/server/support/Integrations/OpenBao/OpenBaoProvider';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, pestTest, travelTo, type TestResponse, matchArray } from '@tests/harness';
import { FakeOpenBao } from '@tests/Support/FakeOpenBao';

type Row = Record<string, unknown>;

const owner = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

beforeEach(() => {
    app.instance('sleep', { usleep: () => undefined });
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(host: string): Promise<string[]> {
                return host.endsWith('.internal') ? ['10.9.9.9'] : ['93.184.215.14'];
            }
        })(),
    );
});

async function openBaoConnect(workspace: Workspace, credentials: Record<string, string | null> = {}, as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? (await owner(workspace)))
        .from(workspace.url('/integrations'))
        .post(workspace.url('/integrations/connect/openbao'), {
            credentials: { url: 'https://bao.example.com:8200', secret: FakeOpenBao.TOKEN, ...credentials },
        });
}

async function openBaoMember(workspace: Workspace, role: string): Promise<User> {
    const user = await UserFactory.new().create();
    await workspace.members().attach(user, { role });

    return user;
}

async function facts(workspace: Workspace, integration: Integration): Promise<{ label: string; value: string }[]> {
    const response = (await actingAs(await owner(workspace)).get(workspace.url('/integrations/' + integration.id))).assertOk();

    return ((response.inertiaProps('integration') as Row).facts as { label: string; value: string }[]) ?? [];
}

const has = (list: { label: string; value: string }[], label: string, value?: string): boolean => list.some((f) => f.label === label && (value === undefined || f.value === value));

const vaultHeader = (r: ClientRequest, name: string, value?: string): boolean => (value === undefined ? r.hasHeader(name) : r.hasHeader(name, value));

test('connecting OpenBao with a token checks the mount, keeps the token encrypted and shows what it found', async () => {
    const bao = FakeOpenBao.install();
    const workspace = await WorkspaceFactory.new().create();

    (await openBaoConnect(workspace, { url: 'bao.example.com:8200/v1/', mount: '/secret/' })).assertSessionHasNoErrors().assertRedirect();

    const integration = await Integration.query().sole();
    expect(integration.label).toBe('bao.example.com');
    expect(integration.credential('secret')).toBe(FakeOpenBao.TOKEN);
    expect(integration.credential('url')).toBe('https://bao.example.com:8200');
    expect(integration.credential('mount')).toBe('secret');
    expect(String((await db().selectFrom('integrations').select('credentials').executeTakeFirst())?.credentials)).not.toContain(FakeOpenBao.TOKEN);
    expect(integration.meta).toMatchObject({
        address: 'https://bao.example.com:8200',
        version: '2.4.1',
        cluster: 'bao-prod',
        auth: 'token',
        mount: 'secret',
        kv: 2,
        namespace: null,
        policies: 'default, serveros-read',
        expires: '2027-01-15T10:00:00Z',
    });
    expect(bao.called()).toEqual(['GET sys/health', 'GET auth/token/lookup-self', 'GET sys/internal/ui/mounts/secret']);
    expect(bao.calls[0].token).toBeNull();
    Http.assertSent((r) => r.hasHeader('X-Vault-Token', FakeOpenBao.TOKEN) && r.url().startsWith('https://bao.example.com:8200/v1/'));

    const activity = await Activity.query().where('action', 'integration.connect').sole();
    expect(JSON.stringify(activity.meta)).not.toContain(FakeOpenBao.TOKEN);

    const page = (await actingAs(await owner(workspace)).get(workspace.url('/integrations/' + integration.id))).assertOk();
    expect((page.inertiaProps('integration') as Row).summary).toBe('secret on bao.example.com');
    expect(((page.inertiaProps('provider') as Row).capabilities as Row[])[0].key).toBe('secrets_mount');
    expect(JSON.stringify(page.inertiaPage().props)).not.toContain(FakeOpenBao.TOKEN);
});

test('an AppRole signs in for a short-lived token, in its namespace, and gives it back after the check', async () => {
    const bao = FakeOpenBao.install();
    bao.mounts = { 'apps/kv': { type: 'kv', options: null } };
    const workspace = await WorkspaceFactory.new().create();

    (await openBaoConnect(workspace, { role_id: FakeOpenBao.ROLE_ID, secret: FakeOpenBao.SECRET_ID, mount: 'apps/kv', namespace: 'team-a/' })).assertSessionHasNoErrors();

    const integration = await Integration.query().sole();
    expect(integration.meta).toMatchObject({ auth: 'approle', mount: 'apps/kv', kv: 1, namespace: 'team-a', expires: null });
    expect(bao.called()).toEqual(['GET sys/health', 'POST auth/approle/login', 'GET sys/internal/ui/mounts/apps/kv', 'POST auth/token/revoke-self']);
    expect(bao.calls[0].namespace).toBeNull();
    matchArray(bao.calls[1], { namespace: 'team-a', token: null, body: { role_id: FakeOpenBao.ROLE_ID, secret_id: FakeOpenBao.SECRET_ID } });
    expect(bao.calls[2]).toMatchObject({ namespace: 'team-a', token: FakeOpenBao.LOGIN_TOKEN });
    const stored = String((await db().selectFrom('integrations').select('credentials').executeTakeFirst())?.credentials);
    expect(JSON.stringify(integration.meta) + stored).not.toContain(FakeOpenBao.SECRET_ID);
    expect(JSON.stringify(integration.meta)).not.toContain(FakeOpenBao.LOGIN_TOKEN);
});

pestTest(
    'a sign-in OpenBao turns down is never saved',
    {
        'a wrong token': [{ secret: 's.not-the-right-token' }, 'OpenBao turned the token down. Check it’s copied in full, hasn’t expired and has the default policy.'],
        'a wrong secret ID': [{ role_id: FakeOpenBao.ROLE_ID, secret: 'not-the-secret-id' }, 'OpenBao turned the role ID and secret ID down. Check both are copied in full and the secret ID hasn’t expired or run out of uses.'],
    } as Record<string, [Record<string, string>, string]>,
    async (credentials, message) => {
        FakeOpenBao.install();
        const workspace = await WorkspaceFactory.new().create();

        (await openBaoConnect(workspace, credentials)).assertSessionHasErrors({ 'credentials.secret': message });

        expect(await Integration.query().count()).toBe(0);
    },
);

test('a root token is refused, and an AppRole that signs in as root gives its token back', async () => {
    const bao = FakeOpenBao.install();
    bao.policies = ['root'];
    const workspace = await WorkspaceFactory.new().create();

    (await openBaoConnect(workspace)).assertSessionHasErrors({ 'credentials.secret': 'That signs in as root. Use an AppRole or token with a policy that only reads your secrets mount.' });
    (await openBaoConnect(workspace, { role_id: FakeOpenBao.ROLE_ID, secret: FakeOpenBao.SECRET_ID })).assertSessionHasErrors('credentials.secret');

    expect(await Integration.query().count()).toBe(0);
    expect(bao.calls[bao.calls.length - 1]).toMatchObject({ path: 'auth/token/revoke-self', token: FakeOpenBao.LOGIN_TOKEN });
});

test('the mount has to be a key-value mount the sign-in can see', async () => {
    const bao = FakeOpenBao.install();
    bao.mounts.pki = { type: 'pki', options: null };
    const workspace = await WorkspaceFactory.new().create();

    (await openBaoConnect(workspace, { mount: 'other' })).assertSessionHasErrors({ 'credentials.mount': 'That sign-in can’t see that mount. Give its policy read on it, or check the mount’s path.' });
    (await openBaoConnect(workspace, { mount: 'pki' })).assertSessionHasErrors({ 'credentials.mount': 'That isn’t a key-value mount. Use the mount your secrets are in.' });
    const refused = (await openBaoConnect(workspace, { mount: 'secret/data' })).assertSessionHasErrors({ 'credentials.mount': 'That path is inside another mount. Use the mount’s own path.' });
    expect(JSON.stringify(refused.session!.get('errors'))).not.toContain('secret/data');
    (await openBaoConnect(workspace, { mount: '../sys' })).assertSessionHasErrors({ 'credentials.mount': 'Use the mount’s path, like secret or apps/kv.' });
    (await openBaoConnect(workspace, { namespace: 'team a' })).assertSessionHasErrors({ 'credentials.namespace': 'Use the namespace’s path, like team-a or team-a/prod.' });

    expect(await Integration.query().count()).toBe(0);
});

pestTest(
    'a sealed OpenBao, or one that isn’t set up, says so before any sign-in is sent',
    [
        ['sealed', 'That OpenBao is sealed. Unseal it, then try again.'],
        ['new', 'That OpenBao isn’t set up yet. Initialize it, then try again.'],
    ] as [string, string][],
    async (state, message) => {
        const bao = FakeOpenBao.install();
        bao.sealed = state === 'sealed';
        bao.initialized = state !== 'new';
        const workspace = await WorkspaceFactory.new().create();

        (await openBaoConnect(workspace)).assertSessionHasErrors({ 'credentials.url': message });

        expect(bao.called()).toEqual(['GET sys/health']);
    },
);

pestTest(
    'an OpenBao address in a private network, or one that isn’t https, is refused before anything is sent',
    {
        'plain http': ['http://bao.example.com:8200'],
        loopback: ['https://127.0.0.1:8200'],
        'a private address': ['https://10.0.0.7:8200'],
        'link local': ['https://169.254.169.254'],
        'a name that points inside': ['https://bao.internal:8200'],
    } as Record<string, [string]>,
    async (url) => {
        FakeOpenBao.install();
        const workspace = await WorkspaceFactory.new().create();

        (await openBaoConnect(workspace, { url })).assertSessionHasErrors('credentials.url');

        expect(await Integration.query().count()).toBe(0);
        Http.assertNothingSent();
    },
);

test('moving an HTTP OpenBao account requires a fresh secret and keeps allowed paths without carrying over versions', async () => {
    const bao = FakeOpenBao.install();
    const workspace = await WorkspaceFactory.new().create();
    const credentials = { url: 'http://old.example.com:8200', secret: 'old-token-not-for-the-new-host', mount: 'secret' };
    const integration = await workspace.integrations().create({
        label: 'old.example.com', provider: 'openbao', credentials, fingerprint: Integration.fingerprintOf('openbao', credentials),
        status: Integration.FAILING, meta: { address: credentials.url, mount: 'secret', kv: 2 },
        settings: { paths: ['secret/apps'], apps: { stale: {} } },
    });
    const url = workspace.url('/integrations/' + integration.id);
    const user = await owner(workspace);
    const move = (secret: string, address = 'https://bao.example.com:8200') => actingAs(user).from(url).put(url + '/openbao-address', { url: address, secret });
    (await actingAs(user).get(url)).assertInertia((page) => page.where('integration.attention', true));
    (await move('', credentials.url)).assertSessionHasErrors('secret');
    (await move(FakeOpenBao.TOKEN, credentials.url)).assertSessionHasErrors('url');
    (await move(FakeOpenBao.TOKEN, 'https://bao.example.com:8200/wrong')).assertSessionHasErrors('url');
    Http.assertNothingSent();
    (await move('wrong-new-token')).assertSessionHasErrors('secret');
    (await move(FakeOpenBao.TOKEN)).assertSessionHasNoErrors();
    expect(JSON.stringify(bao.calls)).not.toContain(credentials.secret);
    await integration.refresh();
    expect(integration.credential('url')).toBe('https://bao.example.com:8200');
    expect(integration.settings).toEqual({ paths: ['secret/apps'] });
    expect(integration.status).toBe(Integration.CONNECTED);
    expect(integration.label).toBe('bao.example.com');
    expect(await Activity.query().where('action', 'integration.openbao_address').count()).toBe(1);
    (await move(FakeOpenBao.TOKEN)).assertNotFound();
});

test('a self-hosted panel can reach its own OpenBao on a private address when it allows that', async () => {
    config({ 'serveros.edition': 'self-hosted', 'monitors.allow_private': true });
    const bao = FakeOpenBao.install();
    const workspace = await WorkspaceFactory.new().create();

    (await openBaoConnect(workspace, { url: 'http://10.0.0.7:8200' })).assertSessionHasErrors('credentials.url');
    Http.assertNothingSent();
    (await openBaoConnect(workspace, { url: 'https://10.0.0.7:8200' })).assertSessionHasNoErrors();

    expect((await Integration.query().sole()).credential('url')).toBe('https://10.0.0.7:8200');
    expect(bao.calls[0].host).toBe('10.0.0.7');
});

test('only people who manage settings connect OpenBao, and Check again marks an account that lost its mount as failing', async () => {
    const bao = FakeOpenBao.install();
    const workspace = await WorkspaceFactory.new().create();

    (await openBaoConnect(workspace, {}, await openBaoMember(workspace, 'member'))).assertForbidden();
    (await openBaoConnect(workspace, {}, await openBaoMember(workspace, 'admin'))).assertSessionHasNoErrors();
    const integration = await Integration.query().sole();

    bao.mounts = {};
    (await actingAs(await owner(workspace)).post(workspace.url('/integrations/' + integration.id + '/check'))).assertRedirect();

    await integration.refresh();
    expect(integration.status).toBe(Integration.FAILING);
    expect(integration.last_error).toBe('That sign-in can’t see secret. Give its policy read on that mount, or check the mount’s path.');
});

test('an AppRole turned on at another path signs in there, and the account says where', async () => {
    const bao = FakeOpenBao.install();
    bao.approle = 'apps/approle';
    const workspace = await WorkspaceFactory.new().create();

    (await openBaoConnect(workspace, { role_id: FakeOpenBao.ROLE_ID, secret: FakeOpenBao.SECRET_ID, auth_mount: '/apps/approle/' })).assertSessionHasNoErrors();

    const integration = await Integration.query().sole();
    expect(integration.credential('auth_mount')).toBe('apps/approle');
    expect(integration.meta).toMatchObject({ auth: 'approle', auth_mount: 'apps/approle' });
    expect(bao.called()).toEqual(['GET sys/health', 'POST auth/apps/approle/login', 'GET sys/internal/ui/mounts/secret', 'POST auth/token/revoke-self']);
    expect(has(await facts(workspace, integration), 'Signs in with', 'AppRole at auth/apps/approle')).toBe(true);

    (await actingAs(await owner(workspace)).post(workspace.url('/integrations/' + integration.id + '/check'))).assertRedirect();
    await integration.refresh();
    expect(integration.status).not.toBe(Integration.FAILING);
    expect(bao.calls[5].path).toBe('auth/apps/approle/login');
});

pestTest(
    'the AppRole path has to be a path',
    { 'a way out': ['../sys'], 'a space': ['app role'], 'a query': ['approle?x=1'], 'a dot segment': ['apps/./approle'] } as Record<string, [string]>,
    async (path) => {
        const bao = FakeOpenBao.install();
        const workspace = await WorkspaceFactory.new().create();

        (await openBaoConnect(workspace, { role_id: FakeOpenBao.ROLE_ID, secret: FakeOpenBao.SECRET_ID, auth_mount: path })).assertSessionHasErrors({
            'credentials.auth_mount': 'Use the AppRole’s path, like approle or apps-approle.',
        });

        expect(bao.calls).toEqual([]);
    },
);

pestTest(
    'an OpenBao with no AppRole at the path says so on the AppRole path, not that the IDs are wrong',
    {
        'AppRole isn’t turned on': [null, 'approle'],
        'AppRole is at another path': ['apps-approle', 'approle'],
    } as Record<string, [string | null, string]>,
    async (approle, path) => {
        const bao = FakeOpenBao.install();
        bao.approle = approle;
        const workspace = await WorkspaceFactory.new().create();

        const refused = (await openBaoConnect(workspace, { role_id: FakeOpenBao.ROLE_ID, secret: FakeOpenBao.SECRET_ID }))
            .assertSessionHasErrors({ 'credentials.auth_mount': 'OpenBao has no AppRole sign-in at that path. Turn AppRole on there, or check the AppRole path and the namespace.' })
            .assertSessionDoesntHaveErrors('credentials.secret');
        expect(JSON.stringify(refused.session!.get('errors'))).not.toContain('auth/' + path);

        expect(await Integration.query().count()).toBe(0);
        expect(bao.calls[bao.calls.length - 1]).toMatchObject({ path: 'auth/approle/login', token: null });
    },
);

pestTest(
    'a namespace OpenBao doesn’t have is said on the namespace, for an AppRole and a token alike',
    {
        'an AppRole': [{ role_id: FakeOpenBao.ROLE_ID, secret: FakeOpenBao.SECRET_ID }, 'auth/approle/login'],
        'a token': [{}, 'auth/token/lookup-self'],
    } as Record<string, [Record<string, string>, string]>,
    async (credentials, call) => {
        const bao = FakeOpenBao.install();
        const workspace = await WorkspaceFactory.new().create();

        const refused = (await openBaoConnect(workspace, { ...credentials, namespace: 'team-b' }))
            .assertSessionHasErrors({ 'credentials.namespace': 'OpenBao has no namespace at that path. Check it, or leave it empty for the root namespace.' })
            .assertSessionDoesntHaveErrors(['credentials.secret', 'credentials.role_id', 'credentials.auth_mount']);
        expect(JSON.stringify(refused.session!.get('errors'))).not.toContain('team-b');

        expect(await Integration.query().count()).toBe(0);
        expect(bao.calls[bao.calls.length - 1]).toMatchObject({ path: call, namespace: 'team-b' });
    },
);

test('a token signs in and checks the mount in its namespace', async () => {
    const bao = FakeOpenBao.install();
    const workspace = await WorkspaceFactory.new().create();

    (await openBaoConnect(workspace, { namespace: '/team-a/' })).assertSessionHasNoErrors();

    expect((await Integration.query().sole()).meta).toMatchObject({ auth: 'token', auth_mount: null, namespace: 'team-a' });
    expect(bao.calls.map((c) => c.namespace)).toEqual([null, 'team-a', 'team-a']);
    Http.assertSent((r) => r.url().endsWith('/auth/token/lookup-self') && vaultHeader(r, 'X-Vault-Namespace', 'team-a') && vaultHeader(r, 'X-Vault-Token', FakeOpenBao.TOKEN));
    Http.assertSent((r) => r.url().endsWith('/sys/internal/ui/mounts/secret') && vaultHeader(r, 'X-Vault-Namespace', 'team-a'));
    Http.assertNotSent((r) => r.url().endsWith('/sys/health') && vaultHeader(r, 'X-Vault-Namespace'));
});

pestTest(
    'the token an AppRole signed in for is given back when the mount check fails',
    {
        'a mount it can’t see': ['other', 'That sign-in can’t see that mount. Give its policy read on it, or check the mount’s path.'],
        'a mount that isn’t key-value': ['pki', 'That isn’t a key-value mount. Use the mount your secrets are in.'],
    } as Record<string, [string, string]>,
    async (mount, message) => {
        const bao = FakeOpenBao.install();
        bao.mounts.pki = { type: 'pki', options: null };
        const workspace = await WorkspaceFactory.new().create();

        (await openBaoConnect(workspace, { role_id: FakeOpenBao.ROLE_ID, secret: FakeOpenBao.SECRET_ID, mount })).assertSessionHasErrors({ 'credentials.mount': message });

        expect(await Integration.query().count()).toBe(0);
        expect(bao.called()).toEqual(['GET sys/health', 'POST auth/approle/login', 'GET sys/internal/ui/mounts/' + mount, 'POST auth/token/revoke-self']);
        expect(bao.calls[bao.calls.length - 1].token).toBe(FakeOpenBao.LOGIN_TOKEN);
    },
);

test('a token is never given back, even when the mount check fails', async () => {
    const bao = FakeOpenBao.install();
    const workspace = await WorkspaceFactory.new().create();

    (await openBaoConnect(workspace, { mount: 'other' })).assertSessionHasErrors('credentials.mount');

    expect(bao.called()).not.toContain('POST auth/token/revoke-self');
});

test('a login refused for another reason than the IDs says so in the panel’s words, never OpenBao’s, which can repeat the secret ID', async () => {
    const bao = FakeOpenBao.install();
    bao.loginRefused = `secret ID ${FakeOpenBao.SECRET_ID} is bound to CIDR 198.51.100.0/24`;
    const workspace = await WorkspaceFactory.new().create();

    const refused = (await openBaoConnect(workspace, { role_id: FakeOpenBao.ROLE_ID, secret: FakeOpenBao.SECRET_ID })).assertSessionHasErrors({
        'credentials.secret': 'OpenBao turned these details down. Check they’re copied in full and still valid.',
    });
    const session = JSON.stringify(refused.session!.all());
    expect(session).not.toContain(FakeOpenBao.SECRET_ID);
    expect(session).not.toContain('198.51.100.0');
});

pestTest(
    'a secret ID with a use limit stops working on a later check, and one without keeps working',
    {
        'one use': [1, true],
        'no limit': [null, false],
    } as Record<string, [number | null, boolean]>,
    async (uses, failing) => {
        const bao = FakeOpenBao.install();
        bao.secretIdUses = uses;
        const workspace = await WorkspaceFactory.new().create();

        (await openBaoConnect(workspace, { role_id: FakeOpenBao.ROLE_ID, secret: FakeOpenBao.SECRET_ID })).assertSessionHasNoErrors();
        const integration = await Integration.query().sole();
        (await actingAs(await owner(workspace)).post(workspace.url('/integrations/' + integration.id + '/check'))).assertRedirect();

        await integration.refresh();
        expect(integration.status === Integration.FAILING).toBe(failing);
        if (failing) {
            expect(integration.last_error).toBe('OpenBao turned the role ID and secret ID down. Check both are copied in full and the secret ID hasn’t expired or run out of uses.');
        }
    },
);

test('the secret ID’s help asks for one with no use limit', () => {
    const help = new OpenBaoProvider().fields().find((field) => field.key === 'secret')!.help ?? '';

    expect(help).toContain('make it with no use limit; a TTL is fine');
    expect(help).not.toContain('uses the secret ID once');
});

test('a performance standby is an OpenBao like any other', async () => {
    const bao = FakeOpenBao.install();
    bao.performanceStandby = true;
    const workspace = await WorkspaceFactory.new().create();

    (await openBaoConnect(workspace)).assertSessionHasNoErrors();

    expect(await Integration.query().count()).toBe(1);
    Http.assertSent((r) => r.url().includes('/sys/health?') && r.url().includes('perfstandbyok=true'));
});

test('a certificate ServerOS doesn’t trust is said in words about the certificate, without trying again', async () => {
    const bao = FakeOpenBao.install();
    bao.untrusted = true;
    const workspace = await WorkspaceFactory.new().create();

    const refused = (await openBaoConnect(workspace)).assertSessionHasErrors({
        'credentials.url': 'ServerOS doesn’t trust that address’s certificate. Use an address whose certificate is from a public authority, like Let’s Encrypt, and names that host.',
    });
    expect(JSON.stringify(refused.session!.get('errors'))).not.toContain('bao.example.com');

    expect(bao.called()).toEqual(['GET sys/health']);
});

pestTest(
    'the token’s end says it ran out once it’s past',
    {
        'still to come': ['2027-01-18T10:00:00Z', 'Token runs out', '3 days from now'],
        past: ['2027-01-12T10:00:00Z', 'Token ran out', '3 days ago'],
    } as Record<string, [string, string, string]>,
    async (expires, label, value) => {
        travelTo('2027-01-15T10:00:00Z');
        const bao = FakeOpenBao.install();
        bao.expires = expires;
        const workspace = await WorkspaceFactory.new().create();
        (await openBaoConnect(workspace)).assertSessionHasNoErrors();

        const list = await facts(workspace, await Integration.query().sole());
        expect(has(list, label, value)).toBe(true);
        expect(has(list, label === 'Token ran out' ? 'Token runs out' : 'Token ran out')).toBe(false);
    },
);

test('OpenBao’s errors are said in the person’s language', async () => {
    FakeOpenBao.install();
    const workspace = await WorkspaceFactory.new().create();
    await (await owner(workspace)).forceFill({ locale: 'de' }).save();

    (await openBaoConnect(workspace, { namespace: 'team-b' })).assertSessionHasErrors({
        'credentials.namespace': 'OpenBao hat unter diesem Pfad keinen Namespace. Prüfen Sie ihn, oder lassen Sie ihn für den Root-Namespace leer.',
    });
});

test('a 400 with no words from OpenBao is about the IDs, not OpenBao’s words twice', async () => {
    const bao = FakeOpenBao.install();
    bao.loginRefused = '';
    const workspace = await WorkspaceFactory.new().create();

    (await openBaoConnect(workspace, { role_id: FakeOpenBao.ROLE_ID, secret: FakeOpenBao.SECRET_ID })).assertSessionHasErrors({
        'credentials.secret': 'OpenBao turned the role ID and secret ID down. Check both are copied in full and the secret ID hasn’t expired or run out of uses.',
    });
});

test('an AppRole path is kept as it was typed, so Check again signs in at the same one', async () => {
    const bao = FakeOpenBao.install();
    bao.approle = 'auth/team-login';
    const workspace = await WorkspaceFactory.new().create();

    (await openBaoConnect(workspace, { role_id: FakeOpenBao.ROLE_ID, secret: FakeOpenBao.SECRET_ID, auth_mount: 'auth/team-login' })).assertSessionHasNoErrors();
    const integration = await Integration.query().sole();
    (await actingAs(await owner(workspace)).post(workspace.url('/integrations/' + integration.id + '/check'))).assertRedirect();

    await integration.refresh();
    expect(integration.credential('auth_mount')).toBe('auth/team-login');
    expect(integration.status).toBe(Integration.CONNECTED);
    expect(bao.called().filter((call) => call.endsWith('/login'))).toEqual(['POST auth/auth/team-login/login', 'POST auth/auth/team-login/login']);
});

/** An OpenBao account as it was kept before the AppRole path field: the same credentials, without auth_mount. */
async function openBaoLegacy(integration: Integration): Promise<Integration> {
    const credentials = { ...(integration.credentials as Record<string, string>) };
    delete credentials.auth_mount;
    await integration.forceFill({ credentials, fingerprint: Integration.fingerprintOf('openbao', credentials) }).save();

    return integration;
}

async function openBaoMigrate(): Promise<void> {
    await addAuthMountToOpenbaoIntegrations.up(db());
}

pestTest(
    'an account connected before the AppRole path field is caught as connected already once it’s migrated',
    {
        'a token': [{}],
        'an AppRole': [{ role_id: FakeOpenBao.ROLE_ID, secret: FakeOpenBao.SECRET_ID }],
    } as Record<string, [Record<string, string>]>,
    async (credentials) => {
        FakeOpenBao.install();
        const workspace = await WorkspaceFactory.new().create();
        (await openBaoConnect(workspace, credentials)).assertSessionHasNoErrors();
        const legacy = await openBaoLegacy(await Integration.query().sole());

        await openBaoMigrate();

        await legacy.refresh();
        expect(legacy.credential('auth_mount')).toBe('approle');
        expect(legacy.credential('secret')).toBe(credentials.secret ?? FakeOpenBao.TOKEN);
        expect(legacy.fingerprint).toBe(Integration.fingerprintOf('openbao', legacy.credentials as Record<string, string>));
        (await openBaoConnect(workspace, credentials)).assertSessionHasErrors({ 'credentials.secret': 'This account is connected already, as bao.example.com.' });
        expect(await Integration.query().count()).toBe(1);
    },
);

test('the migration leaves accounts that have an AppRole path, other providers and a duplicate already made as they are', async () => {
    FakeOpenBao.install();
    const workspace = await WorkspaceFactory.new().create();
    (await openBaoConnect(workspace)).assertSessionHasNoErrors();
    const legacy = await openBaoLegacy(await Integration.query().sole());
    (await openBaoConnect(workspace)).assertSessionHasNoErrors();
    const current = await Integration.query().whereKeyNot(legacy.id).sole();
    const other = await workspace.integrations().create({ provider: 'grafana', label: 'g', credentials: { token: 'x' }, fingerprint: Integration.fingerprintOf('grafana', { token: 'x' }) });
    const before = await Integration.query().pluck('fingerprint', 'id');

    await openBaoMigrate();

    expect(await Integration.query().pluck('fingerprint', 'id')).toEqual(before);
    await legacy.refresh();
    await current.refresh();
    await other.refresh();
    expect(legacy.credentials).not.toHaveProperty('auth_mount');
    expect(current.credential('auth_mount')).toBe('approle');
    expect(other.credentials).toEqual({ token: 'x' });
});
