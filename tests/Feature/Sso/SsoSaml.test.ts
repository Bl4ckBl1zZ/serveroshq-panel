/** tests/Feature/Sso/SsoSamlTest.php */
import { beforeEach, expect, test } from 'vitest';
import { Activity } from '@/server/models/Activity';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { SsoIdentity } from '@/server/sso/models/SsoIdentity';
import { WorkspaceSsoRoleMapping } from '@/server/sso/models/WorkspaceSsoRoleMapping';
import { SamlClient } from '@/server/sso/SamlClient';
import { SsoSession } from '@/server/sso/SsoSession';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { actingAs, assertAuthenticated, assertAuthenticatedAs, assertGuest, config, get, pestTest, post, testSession } from '@tests/harness';
import { logout } from '@tests/Support/Socialite';
import {
    gzinflate,
    ssoCertBody,
    ssoConnection,
    ssoFakeDns,
    ssoHost,
    ssoMake,
    ssoQueryOf,
    ssoRoot,
    ssoSamlKeys,
    ssoSamlPost,
    ssoSamlResponse,
    ssoSamlStart,
    ssoWorkspace,
    time,
    type SsoSamlOptions,
} from '@tests/Support/SsoHelpers';

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
    ssoFakeDns();
});

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

const session = <T = unknown>(key: string): T => testSession().get<T>(key, null as T);

test('starting sends a SAML request to the IdP and remembers its ID', async () => {
    const workspace = await ssoWorkspace('saml');

    const response = await get(ssoRoot(`/sso/${workspace.slug}`));

    const location = String(response.headers.get('location') ?? '');
    expect(location.startsWith('https://idp.example.com/saml/sso?SAMLRequest=')).toBe(true);
    const params = ssoQueryOf(location);
    const xml = gzinflate(params.SAMLRequest);
    const m = /ID="([^"]+)"/.exec(xml);

    expect(xml).toContain(`AssertionConsumerServiceURL="${(await ssoConnection(workspace)).acsUrl()}"`);
    expect(xml).toContain(`<saml:Issuer>${(await ssoConnection(workspace)).spEntityId()}</saml:Issuer>`);
    expect(xml).not.toContain('NameIDPolicy');
    expect(session<Record<string, { request_id: string }>>(SsoSession.FLOWS)[params.RelayState].request_id).toBe(m?.[1]);
});

test('a signed response signs in, links the NameID and joins with the mapped role', async () => {
    const workspace = await ssoWorkspace('saml');
    await WorkspaceSsoRoleMapping.forWorkspace(workspace).create({ group: 'ops', role: 'admin' });
    const connection = await ssoConnection(workspace);
    const [requestId, relay] = await ssoSamlStart(workspace);

    (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId, groups: ['ops', 'staff'] }), relay)).assertRedirect(workspace.url());

    const ada = await User.query().where('email', 'ada@acme.com').sole();
    await assertAuthenticatedAs(ada);
    expect(ada.name).toBe('Ada Lovelace');
    expect(await workspace.roleOf(ada)).toBe('admin');
    expect((await SsoIdentity.query().sole()).subject).toBe('ada@acme.com');
    expect(session(GoogleTeamAccess.VIA)).toBe('sso');
    expect(session(SsoSession.CONNECTION)).toBe(connection.id);
    expect((await Activity.query().where('action', 'member.join').sole()).meta?.via).toBe('sso');
});

test('the ACS keeps no session and needs no CSRF token', async () => {
    const workspace = await ssoWorkspace('saml');
    const connection = await ssoConnection(workspace);

    const response = await post(connection.acsUrl(), { SAMLResponse: ssoSamlResponse(connection) });

    response.assertStatus(303);
    expect(response.baseResponse.cookies).toEqual([]);
});

pestTest(
    'responses that don’t check out are turned down',
    {
        unsigned: [{ sign: 'none' }],
        'signed by someone else': [{ keys: ssoSamlKeys('mallory') }],
        expired: [{ notBefore: time() - 3600, notOnOrAfter: time() - 1800 }],
        'not yet valid': [{ notBefore: time() + 3600, notOnOrAfter: time() + 7200 }],
        'another audience': [{ audience: 'https://other-sp.example.com' }],
        'another destination': [{ destination: 'https://evil.example.com/acs' }],
        'another recipient': [{ recipient: 'https://evil.example.com/acs' }],
        'another issuer': [{ issuer: 'https://evil.example.com' }],
        'an answer to another request': [{ inResponseTo: '_not-our-request' }],
        'no email': [{ email: null, nameId: 'opaque-id-123' }],
        'email off the verified domains': [{ email: 'mallory@evil.com', nameId: 'mallory@evil.com' }],
    },
    async (override: SsoSamlOptions) => {
        const workspace = await ssoWorkspace('saml');
        const connection = await ssoConnection(workspace);
        const [requestId, relay] = await ssoSamlStart(workspace);

        (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId, ...override }), relay))
            .assertRedirect(ssoRoot('/login'))
            .assertSessionHas('oauth_error');

        await assertGuest();
        expect(await User.query().where('email', 'ada@acme.com').exists()).toBe(false);
    },
);

test('a tampered response is turned down', async () => {
    const workspace = await ssoWorkspace('saml');
    const connection = await ssoConnection(workspace);
    const [requestId, relay] = await ssoSamlStart(workspace);

    const xml = Buffer.from(ssoSamlResponse(connection, { inResponseTo: requestId }), 'base64').toString();
    const tampered = xml.replaceAll('ada@acme.com', 'eve@acme.com');

    (await ssoSamlPost(connection, Buffer.from(tampered).toString('base64'), relay)).assertRedirect(ssoRoot('/login'));
    expect(await User.query().where('email', 'eve@acme.com').exists()).toBe(false);
    await assertGuest();
});

test('the same assertion signs in once', async () => {
    const workspace = await ssoWorkspace('saml', { allow_idp_initiated: true });
    const connection = await ssoConnection(workspace);
    const response = ssoSamlResponse(connection);

    (await ssoSamlPost(connection, response)).assertRedirect(workspace.url());
    await logout();

    (await ssoSamlPost(connection, response))
        .assertRedirect(ssoRoot('/login'))
        .assertSessionHas('oauth_error', 'That sign-in has already been used. Start again.');
    await assertGuest();
});

test('an answer to a request works once', async () => {
    const workspace = await ssoWorkspace('saml');
    const connection = await ssoConnection(workspace);
    const [requestId, relay] = await ssoSamlStart(workspace);

    (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId }), relay)).assertRedirect(workspace.url());
    await logout();

    (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId }), relay)).assertRedirect(ssoRoot('/login'));
    await assertGuest();
});

pestTest('sign-ins started at the IdP need the workspace to allow them', [[true], [false]], async (allowed: boolean) => {
    const workspace = await ssoWorkspace('saml', { allow_idp_initiated: allowed });
    const connection = await ssoConnection(workspace);

    const result = await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: null }));

    if (allowed) {
        result.assertRedirect(workspace.url());
        await assertAuthenticated();
    } else {
        result.assertRedirect(ssoRoot('/login')).assertSessionHas('oauth_error', (m: string) => m.includes('only takes sign-ins started from ServerOS'));
        await assertGuest();
    }
});

pestTest('a signed response (not assertion) works only when the connection allows it', [[true], [false]], async (wantAssertionsSigned: boolean) => {
    const workspace = await ssoWorkspace('saml', { want_assertions_signed: wantAssertionsSigned });
    const connection = await ssoConnection(workspace);
    const [requestId, relay] = await ssoSamlStart(workspace);

    const result = await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId, sign: 'response' }), relay);

    if (wantAssertionsSigned) result.assertRedirect(ssoRoot('/login'));
    else result.assertRedirect(workspace.url());
});

test('either of two certificates works, for rotation', async () => {
    const workspace = await ssoWorkspace('saml');
    const connection = await ssoConnection(workspace);
    await connection.forceFill({ idp_certificates: [ssoCertBody(ssoSamlKeys('old')), ssoCertBody(ssoSamlKeys())] }).save();
    const [requestId, relay] = await ssoSamlStart(workspace);

    (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId }), relay)).assertRedirect(workspace.url());
});

test('Entra’s claim names are understood', async () => {
    const workspace = await ssoWorkspace('saml');
    await WorkspaceSsoRoleMapping.forWorkspace(workspace).create({ group: 'f2a1c0de-0000-4000-8000-000000000001', role: 'viewer' });
    const connection = await ssoConnection(workspace);
    const [requestId, relay] = await ssoSamlStart(workspace);

    (
        await ssoSamlPost(
            connection,
            ssoSamlResponse(connection, {
                inResponseTo: requestId,
                nameId: 'Kz0mKkOpaquePersistentId',
                attributes: {
                    'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress': ['grace@acme.com'],
                    'http://schemas.microsoft.com/identity/claims/displayname': ['Grace Hopper'],
                    'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups': ['f2a1c0de-0000-4000-8000-000000000001'],
                },
            }),
            relay,
        )
    ).assertRedirect(workspace.url());

    const grace = await User.query().where('email', 'grace@acme.com').sole();
    expect(grace.name).toBe('Grace Hopper');
    expect(await workspace.roleOf(grace)).toBe('viewer');
    expect((await SsoIdentity.query().sole()).subject).toBe('Kz0mKkOpaquePersistentId');
});

test('attributes repeated under one name are read, as Keycloak sends roles', async () => {
    const workspace = await ssoWorkspace('saml');
    const connection = await ssoConnection(workspace);
    const [requestId, relay] = await ssoSamlStart(workspace);

    (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId, roles: ['offline_access', 'uma_authorization'] }), relay)).assertRedirect(workspace.url());
});

test('our metadata lists the entity ID and the ACS URL', async () => {
    const workspace = await ssoWorkspace('saml');
    const connection = await ssoConnection(workspace);

    const response = await get(connection.metadataUrl());

    response.assertOk().assertHeader('Content-Type', 'application/samlmetadata+xml');
    expect(response.getContent()).toContain(`entityID="${connection.spEntityId()}"`);
    expect(response.getContent()).toContain(`Location="${connection.acsUrl()}"`);
    expect(response.getContent()).toContain('WantAssertionsSigned="true"');
});

test('signing requests makes a key pair and signs the redirect', async () => {
    const workspace = await ssoWorkspace('saml');
    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}`), { sign_requests: true })).assertSessionHasNoErrors();
    const connection = await ssoConnection(workspace);
    await logout();

    expect(connection.sp_certificate).toContain('BEGIN CERTIFICATE');
    const metadata = (await get(connection.metadataUrl())).getContent();
    expect(metadata).toContain('AuthnRequestsSigned="true"');
    expect(metadata).toContain('<ds:X509Certificate>');
    const location = String((await get(ssoRoot(`/sso/${workspace.slug}`))).headers.get('location') ?? '');
    expect(location).toContain('&SigAlg=');
    expect(location).toContain('&Signature=');
});

test('IdP metadata is read for its entity ID, sign-in URL and certificates', async () => {
    const cert = ssoCertBody(ssoSamlKeys());
    const cert2 = ssoCertBody(ssoSamlKeys('old'));
    const xml = `<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="http://www.okta.com/exk123">
  <md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${cert}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>
    <md:KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${cert2}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>
    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://acme.okta.com/app/post"/>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://acme.okta.com/app/sso/saml"/>
  </md:IDPSSODescriptor>
</md:EntityDescriptor>`;

    expect(await ssoMake(SamlClient).parseMetadata(xml)).toEqual({
        entityId: 'http://www.okta.com/exk123',
        ssoUrl: 'https://acme.okta.com/app/sso/saml',
        certificates: [cert, cert2],
        sloUrl: null,
        sloResponseUrl: null,
    });

    const workspace = await ssoWorkspace('saml');
    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}`), { idp_metadata_xml: xml })).assertSessionHasNoErrors();
    const connection = await ssoConnection(workspace);
    expect(connection.idp_entity_id).toBe('http://www.okta.com/exk123');
    expect(connection.idp_sso_url).toBe('https://acme.okta.com/app/sso/saml');
    expect(connection.idp_certificates).toEqual([cert, cert2]);
    expect(connection.tested_at).toBeNull();
});

test('metadata that isn’t an IdP’s is refused', async () => {
    const workspace = await ssoWorkspace('saml');

    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}`), { idp_metadata_xml: '<foo/>' })).assertSessionHasErrors('idp_metadata_xml');
});

test('pasted certificates are checked and kept without their armour', async () => {
    const workspace = await ssoWorkspace('saml');

    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}`), { idp_certificates: `${ssoSamlKeys().cert}\n${ssoSamlKeys('old').cert}` })).assertSessionHasNoErrors();
    expect((await ssoConnection(workspace)).idp_certificates).toEqual([ssoCertBody(ssoSamlKeys()), ssoCertBody(ssoSamlKeys('old'))]);

    (
        await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}`), {
            idp_certificates: '-----BEGIN CERTIFICATE-----\nnope\n-----END CERTIFICATE-----',
        })
    ).assertSessionHasErrors('idp_certificates');
});

test('the current URL php-saml sees is put back afterwards', async () => {
    const workspace = await ssoWorkspace('saml', { allow_idp_initiated: true });
    const connection = await ssoConnection(workspace);

    // PHP: SamlClient points php-saml's $_SERVER['REQUEST_URI'] and Utils' base URL at the ACS
    // for the check, then puts them back. Node has neither global; what carries over is that
    // consume() reads a response on its own, outside any request, and leaves nothing behind.
    const result = await ssoMake(SamlClient).consume(connection, ssoSamlResponse(connection));

    expect(result.profile.email).toBe('ada@acme.com');
    expect(result.nameId).toBe('ada@acme.com');
});
