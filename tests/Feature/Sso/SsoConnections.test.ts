/** tests/Feature/Sso/SsoConnectionsTest.php */
import { beforeEach, expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { db } from '@/server/db';
import { completeSso } from '@/server/db/migrations/2027_01_06_001100_complete_sso';
import { CURLOPT_RESOLVE, Http, Factory as HttpFactory, type Request as HttpRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceEmailDomain } from '@/server/models/WorkspaceEmailDomain';
import { SsoIdentity } from '@/server/sso/models/SsoIdentity';
import { WorkspaceSsoConnection } from '@/server/sso/models/WorkspaceSsoConnection';
import { SamlMetadataRefresher } from '@/server/sso/SamlMetadataRefresher';
import { SsoException } from '@/server/sso/SsoException';
import { SsoHttp } from '@/server/sso/SsoHttp';
import { SsoSession } from '@/server/sso/SsoSession';
import { ActivityGroups } from '@/server/support/Activity/ActivityGroups';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { extensions } from '@/server/support/Extensions/Extensions';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, assertGuest, config, get, matchArray, pestTest, post } from '@tests/harness';
import { logout } from '@tests/Support/Socialite';
import {
    SSO_IDP_ENTITY,
    SSO_ISSUER,
    ssoCertBody,
    ssoConnection,
    ssoFakeDns,
    ssoFakeOidc,
    ssoHost,
    ssoMake,
    ssoOidcSignIn,
    ssoRoot,
    ssoSamlKeys,
    ssoSamlPost,
    ssoSamlResponse,
    ssoSamlStart,
    ssoSpEncryptionKeys,
    ssoWorkspace,
    time,
} from '@tests/Support/SsoHelpers';

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
    ssoFakeOidc();
    // The console and the worker make the Extensions when they start (src/server/console/cli.ts,
    // worker/index.ts), so sso:refresh-metadata and its schedule entry are there; a test makes it here.
    extensions();
});

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

/** What a promise rejects with (null when it resolves), for Pest's toThrow on an async call. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
    return promise.then(
        () => null,
        (e: unknown) => e,
    );
}

async function twoConnections(): Promise<[Workspace, WorkspaceSsoConnection, WorkspaceSsoConnection]> {
    const workspace = await ssoWorkspace();
    const oidc = await ssoConnection(workspace);
    const io = await workspace.emailDomains().create({ domain: 'acme.io' });
    await io.forceFill({ verified_at: now() }).save();
    const saml = await WorkspaceSsoConnection.forWorkspace(workspace).create({ type: 'saml', name: 'Okta' });
    await saml
        .forceFill({
            enabled: true,
            tested_at: now(),
            idp_entity_id: SSO_IDP_ENTITY,
            idp_sso_url: 'https://idp.example.com/saml/sso',
            idp_certificates: [ssoCertBody(ssoSamlKeys())],
            sp_encryption_certificate: ssoSpEncryptionKeys().cert,
            sp_encryption_private_key: ssoSpEncryptionKeys().key,
            require_encrypted_assertions: false,
        })
        .save();
    await saml.domains().attach(io);

    return [await workspace.refresh(), oidc, saml];
}

test('finding SSO by email picks the connection for the email’s domain', async () => {
    const [, oidc, saml] = await twoConnections();

    (await post(ssoRoot('/sso/discover'), { email: 'grace@acme.io' }, { 'X-Inertia': 'true' })).assertHeader('X-Inertia-Location', `${await saml.connectionStartUrl()}&email=grace%40acme.io`);
    (await post(ssoRoot('/sso/discover'), { email: 'ada@acme.com' }, { 'X-Inertia': 'true' })).assertHeader('X-Inertia-Location', `${await oidc.connectionStartUrl()}&email=ada%40acme.com`);
});

test('the workspace’s SSO link asks which connection, unless an email or connection says', async () => {
    const [workspace, , saml] = await twoConnections();
    const connections = [
        { name: 'Acme IdP', url: await (await ssoConnection(workspace)).connectionStartUrl() },
        { name: 'Okta', url: await saml.connectionStartUrl() },
    ];

    (await get(ssoRoot(`/sso/${workspace.slug}`)))
        .assertOk()
        .assertInertia((page) => page.component('auth/SsoChooser').where('workspace', workspace.name).where('connections', connections));

    expect(String((await get(ssoRoot(`/sso/${workspace.slug}?email=grace@acme.io`))).headers.get('Location') ?? '').startsWith('https://idp.example.com/saml/sso?SAMLRequest=')).toBe(true);
    expect(String((await get(ssoRoot(`/sso/${workspace.slug}?login_hint=ada@acme.com`))).headers.get('Location') ?? '').startsWith(`${SSO_ISSUER}/authorize?`)).toBe(true);
    expect(String((await get(await saml.connectionStartUrl())).headers.get('Location') ?? '').startsWith('https://idp.example.com/saml/sso?SAMLRequest=')).toBe(true);
});

test('a connection signs in only emails on its own domains', async () => {
    const [workspace, , saml] = await twoConnections();

    let [requestId, relay] = await ssoSamlStart(workspace, `?connection=${saml.uid}`);
    (await ssoSamlPost(saml, ssoSamlResponse(saml, { inResponseTo: requestId }), relay))
        .assertRedirect(ssoRoot('/login'))
        .assertSessionHas('oauth_error', (m: string) => m.includes('isn’t on a domain Okta signs in for'));
    await assertGuest();

    [requestId, relay] = await ssoSamlStart(workspace, `?connection=${saml.uid}`);
    (await ssoSamlPost(saml, ssoSamlResponse(saml, { inResponseTo: requestId, nameId: 'grace@acme.io', email: 'grace@acme.io' }), relay)).assertRedirect(workspace.url());
    await assertAuthenticatedAs(await User.query().where('email', 'grace@acme.io').sole());
});

test('a session from any of the workspace’s connections passes Require SSO, and identities stay per connection', async () => {
    const [workspace, oidc, saml] = await twoConnections();
    await workspace.forceFill({ require_sso: true }).save();
    const member = await UserFactory.new().create({ email: 'ada@acme.com' });
    await workspace.members().attach(member, { role: 'member' });

    for (const connection of [oidc, saml]) {
        (
            await actingAs(member)
                .withSession({ [GoogleTeamAccess.VIA]: 'sso', [SsoSession.CONNECTION]: connection.id })
                .get(ssoHost(workspace, '/settings/members'))
        ).assertInertia((page) => page.component('workspace/settings/Members'));
    }

    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${oidc.uid}/enabled`), { enabled: false })).assertSessionHasNoErrors();
    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${saml.uid}/enabled`), { enabled: false })).assertSessionHasErrors('enabled');
    (await actingAs(await ownerOf(workspace)).delete(ssoHost(workspace, `/settings/sso/${saml.uid}`))).assertSessionHasErrors('connection');
});

test('a domain belongs to one connection at most', async () => {
    const [workspace, oidc, saml] = await twoConnections();
    const io = await workspace.emailDomains().where('domain', 'acme.io').sole();
    const other = await (await ssoWorkspace(undefined, undefined, undefined, 'other.com')).emailDomains().sole();

    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${oidc.uid}`), { domains: [io.id] })).assertSessionHasErrors({ domains: 'acme.io already signs in through Okta.' });
    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${oidc.uid}`), { domains: [other.id] })).assertSessionHasErrors('domains');

    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${saml.uid}`), { domains: [] })).assertSessionHasNoErrors();
    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${oidc.uid}`), { domains: [io.id, (await oidc.domains().first())!.id] })).assertSessionHasNoErrors();
    expect(await (await oidc.fresh())!.servedDomains()).toEqual(['acme.com', 'acme.io']);
    expect(await (await saml.fresh())!.servedDomains()).toEqual([]);
    expect(((await Activity.query().where('action', 'sso.connection_update').latest('id').first())!.meta as Record<string, unknown>).changed).toEqual(['domains']);
});

test('a new connection takes the verified domains no other connection has', async () => {
    const workspace = await ssoWorkspace();
    const io = await workspace.emailDomains().create({ domain: 'acme.io' });
    await io.forceFill({ verified_at: now() }).save();
    await workspace.emailDomains().create({ domain: 'unverified.com' });

    (await actingAs(await ownerOf(workspace)).post(ssoHost(workspace, '/settings/sso'), { type: 'oidc', name: 'Second' })).assertSessionHasNoErrors();

    expect(await (await WorkspaceSsoConnection.forWorkspace(workspace).where('name', 'Second').sole()).servedDomains()).toEqual(['acme.io']);
    expect(await WorkspaceSsoConnection.forWorkspace(workspace).count()).toBe(2);
});

test('the settings page lists every connection with its domains, and which connection each domain uses', async () => {
    const [workspace, oidc, saml] = await twoConnections();

    (await actingAs(await ownerOf(workspace)).withSession({ 'auth.password_confirmed_at': time() }).get(ssoHost(workspace, '/settings/security'))).assertInertia((page) =>
        page
            .has('sso.connections', 2)
            .where('sso.connections.0.uid', oidc.uid)
            .where('sso.connections.0.domainNames', ['acme.com'])
            .where('sso.connections.1.domainNames', ['acme.io'])
            .where('sso.connections.1.slsUrl', ssoRoot(`/sso/saml/${saml.uid}/sls`))
            .where('sso.backchannelLogoutUrl', ssoRoot('/sso/oidc/backchannel-logout'))
            .where('sso.postLogoutRedirectUri', ssoRoot('/login'))
            .where('sso.domains.1.connection', saml.uid),
    );
});

test('another workspace’s connection isn’t this one’s to change', async () => {
    const workspace = await ssoWorkspace();
    const theirs = await ssoConnection(await ssoWorkspace(undefined, undefined, undefined, 'other.com'));

    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${theirs.uid}`), { name: 'Mine' })).assertNotFound();
    (await actingAs(await ownerOf(workspace)).delete(ssoHost(workspace, `/settings/sso/${theirs.uid}`))).assertNotFound();
});

test('an admin can unlink someone’s SSO identity; their next sign-in links again by email', async () => {
    const workspace = await ssoWorkspace();
    await ssoOidcSignIn(workspace);
    await logout();
    const identity = await SsoIdentity.query().sole();
    const ada = (await identity.user())!;

    (await actingAs(await ownerOf(workspace)).delete(ssoHost(workspace, `/settings/sso/identities/${identity.id}`))).assertSessionHasNoErrors();

    expect(await SsoIdentity.query().count()).toBe(0);
    expect(await workspace.hasMember(ada)).toBe(true);
    const line = await Activity.query().where('action', 'sso.identity_unlink').sole();
    expect(line.subject).toBe(ada.name);
    matchArray(line.meta, { connection: 'Acme IdP', email: 'ada@acme.com' });
    expect(ActivityLine.describe(line, true).verb).toBe('unlinked the SSO sign-in of');
    expect(ActivityGroups.of('sso.identity_unlink')).toBe('security');
    await logout();

    await ssoOidcSignIn(workspace, { sub: 'idp-user-2' });
    await assertAuthenticatedAs(ada);
    expect((await SsoIdentity.query().sole()).subject).toBe('idp-user-2');
});

test('unlinking is for the workspace’s own identities and its managers', async () => {
    const workspace = await ssoWorkspace();
    const other = await ssoWorkspace(undefined, undefined, undefined, 'other.com');
    await ssoOidcSignIn(other, { email: 'x@other.com' });
    await logout();
    const theirs = await SsoIdentity.query().sole();
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });

    (await actingAs(await ownerOf(workspace)).delete(ssoHost(workspace, `/settings/sso/identities/${theirs.id}`))).assertNotFound();
    (await actingAs(member).delete(ssoHost(workspace, `/settings/sso/identities/${theirs.id}`))).assertForbidden();
    expect(await SsoIdentity.query().count()).toBe(1);
});

/** The transport options a faked request was sent with (what Guzzle's options are in the PHP test). */
interface FakeOptions {
    proxy?: unknown;
    progress?: (expected: number, received: number) => void;
    curl?: Record<number, string[]>;
}

function ownHttpFakes(): void {
    Http.swap(new HttpFactory());
}

function metadataXml(certs: string[], entity: string = SSO_IDP_ENTITY): string {
    const descriptors = certs.map((c) => `<md:KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${c}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>`).join('');

    return (
        `<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="${entity}"><md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">` +
        descriptors +
        '<md:SingleLogoutService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://idp.example.com/saml/slo"/>' +
        '<md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://idp.example.com/saml/sso"/>' +
        '</md:IDPSSODescriptor></md:EntityDescriptor>'
    );
}

test('the daily metadata refresh picks up new certificates and notes only real changes', async () => {
    const workspace = await ssoWorkspace('saml', { idp_metadata_url: 'https://idp.example.com/metadata' });
    const connection = await ssoConnection(workspace);
    ownHttpFakes();
    const globals = { metadata: metadataXml([ssoCertBody(ssoSamlKeys()), ssoCertBody(ssoSamlKeys('next'))]) };
    Http.fake({ 'https://idp.example.com/metadata': () => Http.response(globals.metadata) });

    await artisan('sso:refresh-metadata').assertSuccessful();
    await connection.refresh();
    expect(connection.idp_certificates).toEqual([ssoCertBody(ssoSamlKeys()), ssoCertBody(ssoSamlKeys('next'))]);
    expect(connection.idp_slo_url).toBe('https://idp.example.com/saml/slo');
    expect(connection.idp_metadata_refreshed_at).not.toBeNull();
    const line = await Activity.query().where('action', 'sso.metadata_certificates_changed').sole();
    const meta = line.meta as { added: unknown[]; removed: unknown[] };
    expect(meta.added).toHaveLength(1);
    expect(meta.removed).toEqual([]);
    expect(line.user_id).toBeNull();

    await artisan('sso:refresh-metadata').assertSuccessful();
    expect(await Activity.query().where('action', 'sso.metadata_certificates_changed').count()).toBe(1);
});

test('a certificate the daily refresh brings in unlinks the accounts that have their own way in', async () => {
    const workspace = await ssoWorkspace('saml', { idp_metadata_url: 'https://idp.example.com/metadata' });
    const connection = await ssoConnection(workspace);
    const owner = (await workspace.related<User>('owner'))!;
    await connection.identities().create({ user_id: owner.id, subject: 'boss', email: owner.email });
    const made = await UserFactory.new().withoutPassword().create({ email: 'ada@acme.com' });
    await connection.identities().create({ user_id: made.id, subject: 'ada@acme.com', email: 'ada@acme.com' });
    ownHttpFakes();
    const globals = { metadata: metadataXml([ssoCertBody(ssoSamlKeys())]) };
    Http.fake({ 'https://idp.example.com/metadata': () => Http.response(globals.metadata) });

    await artisan('sso:refresh-metadata').assertSuccessful();
    expect(await connection.identities().count()).toBe(2);

    globals.metadata = metadataXml([ssoCertBody(ssoSamlKeys('next'))]);
    await artisan('sso:refresh-metadata').assertSuccessful();

    expect((await connection.refresh()).idp_certificates).toEqual([ssoCertBody(ssoSamlKeys('next'))]);
    expect(await connection.identities().pluck('user_id')).toEqual([made.id]);
    const line = await Activity.query().where('action', 'sso.identities_reset').sole();
    expect(line.meta).toEqual({ count: 1 });
    expect(line.user_id).toBeNull();
});

test('when the metadata can’t be read, the saved copy stays and the log hears it once', async () => {
    const workspace = await ssoWorkspace('saml', { idp_metadata_url: 'https://idp.example.com/metadata' });
    const connection = await ssoConnection(workspace);
    const before = connection.idp_certificates as string[];
    ownHttpFakes();
    const globals = { metadataStatus: 500 };
    Http.fake({ 'https://idp.example.com/metadata': () => Http.response(globals.metadataStatus === 200 ? metadataXml(before) : 'down', globals.metadataStatus) });

    const refresher = ssoMake(SamlMetadataRefresher);
    expect(await refresher.refresh(connection)).toBe('failed');
    expect(await refresher.refresh((await connection.fresh())!)).toBe('failed');
    await connection.refresh();
    expect(connection.idp_certificates).toEqual(before);
    expect(connection.idp_metadata_error).not.toBeNull();
    expect(await Activity.query().where('action', 'sso.metadata_refresh_failed').count()).toBe(1);

    globals.metadataStatus = 200;
    expect(await refresher.refresh(connection)).toBe('unchanged');
    expect((await connection.fresh())!.idp_metadata_error).toBeNull();
    globals.metadataStatus = 500;
    await refresher.refresh((await connection.fresh())!);
    expect(await Activity.query().where('action', 'sso.metadata_refresh_failed').count()).toBe(2);
});

test('metadata that now describes another IdP is refused, the saved copy kept', async () => {
    const workspace = await ssoWorkspace('saml', { idp_metadata_url: 'https://idp.example.com/metadata' });
    const connection = await ssoConnection(workspace);
    ownHttpFakes();
    Http.fake({ 'https://idp.example.com/metadata': Http.response(metadataXml([ssoCertBody(ssoSamlKeys('mallory'))], 'https://evil.example.com')) });

    expect(await ssoMake(SamlMetadataRefresher).refresh(connection)).toBe('failed');
    expect((await connection.fresh())!.idp_certificates).toEqual([ssoCertBody(ssoSamlKeys())]);
    expect((await connection.fresh())!.idp_metadata_error).toContain('different identity provider');
});

test('the refresh replaces a logout URL from the metadata, never one typed in', async () => {
    const workspace = await ssoWorkspace('saml', { idp_metadata_url: 'https://idp.example.com/metadata' });
    const connection = await ssoConnection(workspace);
    ownHttpFakes();
    const globals = { metadata: '' };
    Http.fake({ 'https://idp.example.com/metadata': () => Http.response(globals.metadata) });

    globals.metadata = metadataXml([ssoCertBody(ssoSamlKeys())]);
    await ssoMake(SamlMetadataRefresher).refresh(connection);
    expect((await connection.fresh())!.idp_slo_url).toBe('https://idp.example.com/saml/slo');

    globals.metadata = metadataXml([ssoCertBody(ssoSamlKeys())]).replaceAll('/saml/slo', '/saml/logout');
    await ssoMake(SamlMetadataRefresher).refresh((await connection.fresh())!);
    expect((await connection.fresh())!.idp_slo_url).toBe('https://idp.example.com/saml/logout');

    await (await connection.fresh())!.forceFill({ idp_slo_url: 'https://idp.example.com/custom-logout' }).save();
    await ssoMake(SamlMetadataRefresher).refresh((await connection.fresh())!);
    expect((await connection.fresh())!.idp_slo_url).toBe('https://idp.example.com/custom-logout');
});

test('one connection failing doesn’t stop the refresh for the rest', async () => {
    await ssoWorkspace('saml', { idp_metadata_url: 'https://idp.example.com/metadata' });
    await ssoWorkspace('saml', { idp_metadata_url: 'https://idp.example.com/metadata' }, undefined, 'other.com');
    const seen: number[] = [];
    app.instance(
        SamlMetadataRefresher.phpClass,
        new (class extends SamlMetadataRefresher {
            override async refresh(connection: WorkspaceSsoConnection): Promise<'unchanged' | 'changed' | 'failed'> {
                seen.push(connection.id);
                if (seen.length === 1) {
                    throw new Error('Boom');
                }

                return 'unchanged';
            }
        })(),
    );

    await artisan('sso:refresh-metadata').assertSuccessful().expectsOutputToContain('1 failed');

    expect(seen).toHaveLength(2);
});

test('answers bigger than 1 MB are refused, and no proxy from the environment is used', async () => {
    ownHttpFakes();
    const captured: { options: FakeOptions | null } = { options: null };
    Http.fake((_request: HttpRequest, o: unknown) => {
        captured.options = o as FakeOptions;

        return Http.response('x'.repeat(SsoHttp.MAX_BYTES + 1));
    });

    const error = await rejection(SsoHttp.get('https://idp.example.com/metadata'));
    expect(error).toBeInstanceOf(SsoException);
    expect((error as Error).message).toContain('more than ServerOS reads');
    expect(captured.options!.proxy).toEqual({ no: ['*'] });
    expect(typeof captured.options!.progress).toBe('function');
    expect(() => captured.options!.progress!(SsoHttp.MAX_BYTES + 1, 0)).toThrow(SsoException);
});

test('the refresh is scheduled daily', async () => {
    await artisan('schedule:list').expectsOutputToContain('sso:refresh-metadata');
});

pestTest(
    'private, loopback, link-local and reserved addresses aren’t public',
    [
        ['93.184.216.34', true],
        ['2606:2800:220:1:248:1893:25c8:1946', true],
        ['10.1.2.3', false],
        ['172.16.0.1', false],
        ['192.168.1.1', false],
        ['127.0.0.1', false],
        ['0.0.0.0', false],
        ['169.254.169.254', false],
        ['100.64.0.1', false],
        ['100.127.255.254', false],
        ['198.18.0.1', false],
        ['224.0.0.1', false],
        ['::1', false],
        ['fe80::1', false],
        ['fd00::1', false],
        ['::ffff:127.0.0.1', false],
        ['64:ff9b::7f00:1', false],
        ['::127.0.0.1', false],
        ['::a9fe:a9fe', false],
        ['::5db8:d822', false],
    ],
    (ip: string, isPublic: boolean) => {
        expect(SsoHttp.isPublic(ip)).toBe(isPublic);
    },
);

pestTest(
    'a host that resolves to any private address is refused before anything is sent',
    {
        private: [['10.0.0.5']],
        'public and private': [['93.184.216.34', '10.0.0.5']],
        'metadata service': [['169.254.169.254']],
        nothing: [[]],
    },
    async (addresses: string[]) => {
        ownHttpFakes();
        ssoFakeDns({ 'idp.example.com': addresses });
        Http.fake();

        expect(await SsoHttp.problemWith('https://idp.example.com/.well-known/openid-configuration')).not.toBeNull();
        Http.assertNothingSent();
    },
);

test('requests connect to the address that was checked', async () => {
    ownHttpFakes();
    ssoFakeDns({ 'idp.example.com': ['93.184.216.40'] });
    const captured: { seen: unknown } = { seen: null };
    Http.fake((_request: HttpRequest, options: unknown) => {
        captured.seen = (options as FakeOptions).curl?.[CURLOPT_RESOLVE] ?? null;

        return Http.response({ ok: true });
    });

    await SsoHttp.get('https://idp.example.com/jwks');

    expect(captured.seen).toEqual(['idp.example.com:443:93.184.216.40']);
});

test('a redirect to a private address isn’t followed', async () => {
    ownHttpFakes();
    ssoFakeDns({ 'idp.example.com': ['93.184.216.40'], 'internal.example.com': ['10.0.0.1'] });
    Http.fake({
        'https://idp.example.com/*': Http.response('', 302, { Location: 'https://internal.example.com/secret' }),
        '*': Http.response('secret'),
    });

    expect(await rejection(SsoHttp.get('https://idp.example.com/metadata'))).toBeInstanceOf(SsoException);
    Http.assertSentCount(1);
});

test('a redirect to a public address is followed, pinned too', async () => {
    ownHttpFakes();
    ssoFakeDns({ 'idp.example.com': ['93.184.216.40'], 'cdn.example.com': ['93.184.216.41'] });
    const pins: unknown[] = [];
    Http.fake((request: HttpRequest, options: unknown) => {
        pins.push((options as FakeOptions).curl?.[CURLOPT_RESOLVE]?.[0] ?? null);

        return request.url().includes('idp.example.com') ? Http.response('', 301, { Location: 'https://cdn.example.com/metadata.xml' }) : Http.response('<xml/>');
    });

    expect((await SsoHttp.get('https://idp.example.com/metadata')).body()).toBe('<xml/>');
    expect(pins).toEqual(['idp.example.com:443:93.184.216.40', 'cdn.example.com:443:93.184.216.41']);
});

test('SAML metadata on a private address is refused from the settings page', async () => {
    const workspace = await ssoWorkspace('saml');
    ownHttpFakes();
    ssoFakeDns({ 'metadata.internal': ['192.168.0.10'] });
    Http.fake();

    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}`), { idp_metadata_url: 'https://metadata.internal/saml' })).assertSessionHasErrors(
        'idp_metadata_url',
    );
    Http.assertNothingSent();
});

test('SSO_ALLOW_INSECURE_URLS lets a local IdP through, unpinned', async () => {
    config({ 'sso.allow_insecure_urls': true });

    expect(await SsoHttp.problemWith('http://localhost:8080/realms/test')).toBeNull();
    expect(await SsoHttp.target('http://localhost:8080/realms/test')).toBeNull();
});

test('SSO and SCIM keep working while the site is coming soon', async () => {
    config({ 'serveros.coming_soon': true });
    const workspace = await ssoWorkspace();

    expect(String((await get(ssoRoot(`/sso/${workspace.slug}`))).headers.get('Location') ?? '').startsWith(`${SSO_ISSUER}/authorize?`)).toBe(true);
    (await post(ssoRoot('/sso/discover'), { email: 'ada@acme.com' }, { 'X-Inertia': 'true' })).assertStatus(409);
    (await post(ssoRoot('/sso/oidc/backchannel-logout'), { logout_token: 'a.b.c' })).assertStatus(400);
    // The SCIM half of this check comes with the SCIM port.
});

test('connections made before there could be several serve all their workspace’s verified domains', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const a = await workspace.emailDomains().create({ domain: 'one.com' });
    await a.forceFill({ verified_at: now() }).save();
    const b = await workspace.emailDomains().create({ domain: 'two.com' });
    await b.forceFill({ verified_at: now() }).save();
    await workspace.emailDomains().create({ domain: 'pending.com' });
    const connection = await WorkspaceSsoConnection.forWorkspace(workspace).create({ type: 'oidc', name: 'Old' });

    await completeSso.down!(db());
    await completeSso.up(db());

    expect(await (await WorkspaceSsoConnection.query().find(connection.id))!.servedDomains()).toEqual(['one.com', 'two.com']);
    expect(await WorkspaceEmailDomain.query().count()).toBe(3);
});
