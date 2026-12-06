/** tests/Feature/Sso/SsoBrowserAddressesTest.php */
import { beforeEach, expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { db } from '@/server/db';
import { clearUnsafeSsoUrls } from '@/server/db/migrations/2027_01_06_001200_clear_unsafe_sso_urls';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceSsoConnection } from '@/server/sso/models/WorkspaceSsoConnection';
import { SsoHttp } from '@/server/sso/SsoHttp';
import { extensions } from '@/server/support/Extensions/Extensions';
import { actingAs, call, config, get, pestTest, type TestResponse } from '@tests/harness';
import { SSO_IDP_ENTITY, ssoCertBody, ssoConnection, ssoFakeDns, ssoHost, ssoRoot, ssoSamlKeys, ssoSignXml, ssoWorkspace } from '@tests/Support/SsoHelpers';

const SSO_SCRIPT_ADDRESS = "javascript://serveros/%0Avoid(document.title='MARKER')";

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
    ssoFakeDns();
    Http.preventStrayRequests();
    // The console makes the Extensions when it starts, so sso:refresh-metadata is there.
    extensions();
});

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

function ssoAddressMetadata(o: { slo?: string; response?: string; sso?: string } = {}): string {
    const attr = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

    return (
        `<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="${SSO_IDP_ENTITY}">` +
        '<md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">' +
        `<md:KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${ssoCertBody(ssoSamlKeys())}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>` +
        `<md:SingleLogoutService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${attr(o.slo ?? 'https://idp.example.com/saml/slo')}"` +
        (o.response !== undefined ? ` ResponseLocation="${attr(o.response)}"` : '') +
        '/>' +
        `<md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${attr(o.sso ?? 'https://idp.example.com/saml/sso')}"/>` +
        '</md:IDPSSODescriptor></md:EntityDescriptor>'
    );
}

async function ssoAddressLogoutPost(connection: WorkspaceSsoConnection): Promise<TestResponse> {
    const instant = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const xml =
        `<samlp:LogoutRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_lr${Str.random(24)}" Version="2.0" IssueInstant="${instant}" Destination="${connection.slsUrl()}">` +
        `<saml:Issuer>${SSO_IDP_ENTITY}</saml:Issuer>` +
        '<saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">nobody@acme.com</saml:NameID>' +
        '</samlp:LogoutRequest>';

    return call('POST', connection.slsUrl(), { SAMLRequest: Buffer.from(ssoSignXml(xml, ssoSamlKeys())).toString('base64'), RelayState: 'x' });
}

pestTest(
    'only web addresses count as safe to send a browser to',
    [
        ['https://idp.example.com/saml/slo', true],
        ['HTTPS://idp.example.com/slo?a=b', true],
        ['http://idp.example.com/slo', false],
        [SSO_SCRIPT_ADDRESS, false],
        ['javascript:alert(1)', false],
        ['data:text/html,hi', false],
        ['https:///no-host', false],
        ['https://idp.example.com/"onmouseover=x', false],
        ['java\tscript://x/', false],
        ['', false],
    ],
    (url: string, safe: boolean) => {
        expect(SsoHttp.isBrowserSafe(url)).toBe(safe);
    },
);

test('http addresses are safe only where insecure URLs are allowed', () => {
    config({ 'sso.allow_insecure_urls': true });

    expect(SsoHttp.isBrowserSafe('http://idp.test/slo')).toBe(true);
    expect(SsoHttp.isBrowserSafe(SSO_SCRIPT_ADDRESS)).toBe(false);
});

const UNSAFE_METADATA: Record<string, [{ slo?: string; response?: string; sso?: string }]> = {
    'logout response address': [{ response: SSO_SCRIPT_ADDRESS }],
    'logout address': [{ slo: SSO_SCRIPT_ADDRESS }],
    'sign-in address': [{ sso: SSO_SCRIPT_ADDRESS }],
};

pestTest('metadata with an address that is not a web address is refused when saved', UNSAFE_METADATA, async (metadata) => {
    const workspace = await ssoWorkspace('saml');
    const connection = await ssoConnection(workspace);

    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${connection.uid}`), { idp_metadata_xml: ssoAddressMetadata(metadata) })).assertSessionHasErrors('idp_metadata_xml');

    await connection.refresh();
    expect(connection.idp_slo_url).toBeNull();
    expect(connection.idp_slo_response_url).toBeNull();
    expect(connection.idp_sso_url).toBe('https://idp.example.com/saml/sso');
});

pestTest('the daily metadata refresh refuses the same addresses and keeps what it had', UNSAFE_METADATA, async (metadata) => {
    const workspace = await ssoWorkspace('saml');
    const connection = await ssoConnection(workspace);
    const served = { xml: ssoAddressMetadata({ response: 'https://idp.example.com/saml/slo-done' }) };
    Http.fake({ 'https://idp.example.com/metadata': () => Http.response(served.xml) });
    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${connection.uid}`), { idp_metadata_url: 'https://idp.example.com/metadata' })).assertSessionHasNoErrors();
    expect((await connection.refresh()).idp_slo_response_url).toBe('https://idp.example.com/saml/slo-done');

    served.xml = ssoAddressMetadata(metadata);
    await artisan('sso:refresh-metadata');

    await connection.refresh();
    expect(connection.idp_slo_url).toBe('https://idp.example.com/saml/slo');
    expect(connection.idp_slo_response_url).toBe('https://idp.example.com/saml/slo-done');
    expect(connection.idp_sso_url).toBe('https://idp.example.com/saml/sso');
    expect(connection.idp_metadata_error).not.toBeNull();
});

pestTest(
    'a stored address that is not a web address never reaches the logout page',
    {
        'response address': [{ idp_slo_url: 'https://idp.example.com/saml/slo', idp_slo_response_url: SSO_SCRIPT_ADDRESS }],
        'logout address': [{ idp_slo_url: SSO_SCRIPT_ADDRESS }],
    } as Record<string, [Record<string, string>]>,
    async (stored) => {
        const workspace = await ssoWorkspace('saml', stored);
        const connection = await ssoConnection(workspace);

        const response = await ssoAddressLogoutPost(connection);

        response.assertRedirect(ssoRoot('/login'));
        expect(response.getContent()).not.toContain('javascript:');
        expect(response.getContent()).not.toContain('<form');
    },
);

test('a stored sign-in address that is not a web address stops the sign-in', async () => {
    const workspace = await ssoWorkspace('saml', { idp_sso_url: SSO_SCRIPT_ADDRESS });

    const response = await get(ssoRoot('/sso/' + workspace.slug));

    response.assertRedirect(ssoRoot('/login')).assertSessionHas('oauth_error');
    expect(String(response.headers.get('Location') ?? '')).not.toContain('javascript');
});

test('the logout page lets its one script run and its form post to the provider only', async () => {
    const workspace = await ssoWorkspace('saml', { idp_slo_url: 'https://idp.example.com/saml/slo' });

    const response = (await ssoAddressLogoutPost(await ssoConnection(workspace))).assertOk();

    const html = response.getContent();
    const policy = String(response.headers.get('Content-Security-Policy') ?? '');
    const nonce = /script-src 'nonce-([A-Za-z0-9]+)'/.exec(policy);
    expect(nonce).not.toBeNull();
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain('form-action https://idp.example.com;');
    expect(policy).toContain("frame-ancestors 'none'");
    expect(html).toContain('<form method="post" action="https://idp.example.com/saml/slo">');
    expect(html).toContain('<script nonce="' + nonce![1] + '">');
    expect(html).not.toContain('onload=');
    expect(response.headers.get('X-Frame-Options')).toBe('DENY');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
});

pestTest('a connection that is off, or in a workspace without SSO, ends the sessions and sends the browser nowhere else', [['off'], ['no plan']], async (kase: string) => {
    const workspace = await ssoWorkspace('saml', { idp_slo_url: 'https://idp.example.com/saml/slo', enabled: kase !== 'off' });
    if (kase === 'no plan') {
        await workspace.forceFill({ plan: null, trial_ends_at: now().subDay() }).save();
        expect((await workspace.refresh()).hasSso()).toBe(false);
    }

    (await ssoAddressLogoutPost(await ssoConnection(workspace))).assertRedirect(ssoRoot('/login'));
});

test('addresses saved before the check are cleared', async () => {
    const bad = await ssoConnection(
        await ssoWorkspace('saml', {
            idp_slo_url: 'JavaScript:alert(1)',
            idp_slo_response_url: SSO_SCRIPT_ADDRESS,
            idp_metadata_slo_url: 'data:text/html,x',
        }),
    );
    const good = await ssoConnection(await ssoWorkspace('saml', { idp_slo_url: 'https://idp.example.com/saml/slo', idp_slo_response_url: 'HTTPS://idp.example.com/done' }, undefined, 'other.com'));

    await clearUnsafeSsoUrls.up(db());

    expect(
        await db().selectFrom('workspace_sso_connections').select(['idp_sso_url', 'idp_slo_url', 'idp_slo_response_url', 'idp_metadata_slo_url']).where('id', '=', bad.id).executeTakeFirst(),
    ).toEqual({ idp_sso_url: 'https://idp.example.com/saml/sso', idp_slo_url: null, idp_slo_response_url: null, idp_metadata_slo_url: null });
    await good.refresh();
    expect(good.idp_slo_url).toBe('https://idp.example.com/saml/slo');
    expect(good.idp_slo_response_url).toBe('HTTPS://idp.example.com/done');
});
