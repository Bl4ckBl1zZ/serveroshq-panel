/** tests/Feature/Sso/SsoEncryptionTest.php */
import crypto from 'node:crypto';
import { DOMParser } from '@xmldom/xmldom';
import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { completeSso } from '@/server/db/migrations/2027_01_06_001100_complete_sso';
import { Plan } from '@/server/enums/Plan';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceSsoConnection } from '@/server/sso/models/WorkspaceSsoConnection';
import { SamlClient } from '@/server/sso/SamlClient';
import { SamlDecrypter } from '@/server/sso/SamlDecrypter';
import { SsoException } from '@/server/sso/SsoException';
import { ActivityGroups } from '@/server/support/Activity/ActivityGroups';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, assertAuthenticated, assertAuthenticatedAs, assertGuest, config, get, pestTest, post } from '@tests/harness';
import { logout } from '@tests/Support/Socialite';
import {
    XMLSecurityDSig,
    XMLSecurityKey,
    ssoConnection,
    ssoEncryptXml,
    ssoFakeDns,
    ssoHost,
    ssoMake,
    ssoQueryOf,
    ssoQueryString,
    ssoRoot,
    ssoSamlPost,
    ssoSamlResponse,
    ssoSamlStart,
    ssoSpEncryptionKeys,
    ssoWorkspace,
    time,
} from '@tests/Support/SsoHelpers';

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
    ssoFakeDns();
});

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

function encryptedWorkspace(connection: Record<string, unknown> = {}): Promise<Workspace> {
    return ssoWorkspace('saml', { require_encrypted_assertions: true, ...connection });
}

const substrCount = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

pestTest(
    'an encrypted assertion is decrypted and signs in',
    {
        'AES-256-GCM, RSA-OAEP-MGF1P': [XMLSecurityKey.AES256_GCM, XMLSecurityKey.RSA_OAEP_MGF1P, null],
        'AES-128-GCM, RSA-OAEP with SHA-256': [XMLSecurityKey.AES128_GCM, XMLSecurityKey.RSA_OAEP, 'http://www.w3.org/2001/04/xmlenc#sha256'],
        'AES-256-GCM, RSA-OAEP-MGF1P with SHA-256': [XMLSecurityKey.AES256_GCM, XMLSecurityKey.RSA_OAEP_MGF1P, 'http://www.w3.org/2001/04/xmlenc#sha256'],
        'AES-256-GCM, RSA-OAEP with SHA-256 and MGF1-SHA-256': [XMLSecurityKey.AES256_GCM, XMLSecurityKey.RSA_OAEP, 'http://www.w3.org/2001/04/xmlenc#sha256', 'http://www.w3.org/2009/xmlenc11#mgf1sha256'],
    },
    async (dataAlg: string, keyAlg: string, digest: string | null, mgf: string | null = null) => {
        const workspace = await encryptedWorkspace();
        const connection = await ssoConnection(workspace);
        const [requestId, relay] = await ssoSamlStart(workspace);

        (
            await ssoSamlPost(
                connection,
                ssoSamlResponse(connection, {
                    inResponseTo: requestId,
                    encrypt: ssoSpEncryptionKeys().cert,
                    dataAlg,
                    keyAlg,
                    digest,
                    mgf,
                }),
                relay,
            )
        ).assertRedirect(workspace.url());

        await assertAuthenticatedAs(await User.query().where('email', 'ada@acme.com').sole());
    },
);

test('an unencrypted assertion is refused, with a message that says why, when encryption is required', async () => {
    const workspace = await encryptedWorkspace();
    const connection = await ssoConnection(workspace);
    const [requestId, relay] = await ssoSamlStart(workspace);

    (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId }), relay))
        .assertRedirect(ssoRoot('/login'))
        .assertSessionHas('oauth_error', (message: string) => message.includes('sent the sign-in unencrypted, and this connection requires encrypted assertions'));
    await assertGuest();
});

test('with the requirement off, plain and encrypted assertions both sign in', async () => {
    const workspace = await ssoWorkspace('saml');
    const connection = await ssoConnection(workspace);

    let [requestId, relay] = await ssoSamlStart(workspace);
    (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId }), relay)).assertRedirect(workspace.url());
    await logout();

    [requestId, relay] = await ssoSamlStart(workspace);
    (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId, encrypt: ssoSpEncryptionKeys().cert }), relay)).assertRedirect(workspace.url());
    await assertAuthenticated();
});

test('an assertion encrypted to another key is refused', async () => {
    const workspace = await encryptedWorkspace();
    const connection = await ssoConnection(workspace);
    const [requestId, relay] = await ssoSamlStart(workspace);

    (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId, encrypt: ssoSpEncryptionKeys('stranger').cert }), relay))
        .assertRedirect(ssoRoot('/login'))
        .assertSessionHas('oauth_error', SamlDecrypter.FAILED);
    await assertGuest();
});

pestTest(
    'RSA 1.5 key transport, AES-CBC and other content ciphers are refused',
    {
        'RSA 1.5': [XMLSecurityKey.AES256_GCM, XMLSecurityKey.RSA_1_5],
        'AES-256-CBC': [XMLSecurityKey.AES256_CBC, XMLSecurityKey.RSA_OAEP_MGF1P],
        'AES-128-CBC': [XMLSecurityKey.AES128_CBC, XMLSecurityKey.RSA_OAEP_MGF1P],
        'AES-192-GCM': [XMLSecurityKey.AES192_GCM, XMLSecurityKey.RSA_OAEP_MGF1P],
        'Triple DES': [XMLSecurityKey.TRIPLEDES_CBC, XMLSecurityKey.RSA_OAEP_MGF1P],
    },
    async (dataAlg: string, keyAlg: string) => {
        const workspace = await encryptedWorkspace();
        const connection = await ssoConnection(workspace);
        const [requestId, relay] = await ssoSamlStart(workspace);

        (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId, encrypt: ssoSpEncryptionKeys().cert, dataAlg, keyAlg }), relay)).assertRedirect(ssoRoot('/login'));
        await assertGuest();
    },
);

function encryptedResponseWith(connection: WorkspaceSsoConnection, requestId: string, encryptedData: () => string): string {
    const xml = Buffer.from(ssoSamlResponse(connection, { inResponseTo: requestId, encrypt: ssoSpEncryptionKeys().cert }), 'base64').toString();

    return Buffer.from(xml.replace(/<xenc:EncryptedData .*<\/xenc:EncryptedData>/s, () => encryptedData())).toString('base64');
}

test('every way an encrypted assertion fails to open or read says the same thing, here and in a test sign-in', async () => {
    const workspace = await encryptedWorkspace();
    const connection = await ssoConnection(workspace);
    const cert = ssoSpEncryptionKeys().cert;
    const cases: Record<string, () => string> = {
        'another key': () => ssoEncryptXml('<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"/>', ssoSpEncryptionKeys('stranger').cert, XMLSecurityKey.AES256_GCM, XMLSecurityKey.RSA_OAEP_MGF1P),
        'not XML inside': () => ssoEncryptXml('this is not < xml', cert, XMLSecurityKey.AES256_GCM, XMLSecurityKey.RSA_OAEP_MGF1P),
        'not an assertion inside': () => ssoEncryptXml('<saml:Foo xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">x</saml:Foo>', cert, XMLSecurityKey.AES256_GCM, XMLSecurityKey.RSA_OAEP_MGF1P),
        'an assertion that breaks the schema': () =>
            ssoEncryptXml(
                '<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_x" Version="2.0" IssueInstant="2026-01-01T00:00:00Z"><saml:Nonsense/></saml:Assertion>',
                cert,
                XMLSecurityKey.AES256_GCM,
                XMLSecurityKey.RSA_OAEP_MGF1P,
            ),
        'a broken ciphertext': () =>
            ssoEncryptXml('<x/>', cert, XMLSecurityKey.AES256_GCM, XMLSecurityKey.RSA_OAEP_MGF1P).replace(
                /(<xenc:CipherData><xenc:CipherValue>)([^<]+)(<\/xenc:CipherValue><\/xenc:CipherData><\/xenc:EncryptedData>)/g,
                (_m, open: string, value: string, close: string) => open + Buffer.from(value, 'base64').subarray(0, 20).toString('base64') + close,
            ),
        'no key': () => ssoEncryptXml('<x/>', cert, XMLSecurityKey.AES256_GCM, XMLSecurityKey.RSA_OAEP_MGF1P).replace(/<ds:KeyInfo>.*<\/ds:KeyInfo>/gs, ''),
    };

    for (const data of Object.values(cases)) {
        const [requestId, relay] = await ssoSamlStart(workspace);
        (await ssoSamlPost(connection, encryptedResponseWith(connection, requestId, data), relay))
            .assertRedirect(ssoRoot('/login'))
            .assertSessionHas('oauth_error', SamlDecrypter.FAILED);
        await assertGuest();
    }

    for (const data of Object.values(cases)) {
        actingAs(await ownerOf(workspace));
        const [requestId, relay] = await ssoSamlStart(workspace, '?test=1');
        const finish = await ssoSamlPost(connection, encryptedResponseWith(connection, requestId, data), relay);
        const query = ssoQueryOf(finish.headers.get('location'));
        const outcome = await Cache.get<{ ok: boolean; error: string; detail: string }>(`sso:test:${query.sso_test}`);
        expect(outcome?.ok).toBe(false);
        expect(outcome?.error).toBe(SamlDecrypter.FAILED);
        expect(outcome?.detail).toBe(SamlDecrypter.FAILED_DETAIL);
    }
    const metas = await Activity.query().where('action', 'sso.connection_test').pluck('meta');
    expect([...new Map(metas.map((meta) => [JSON.stringify(meta), meta])).values()]).toEqual([{ ok: false }]);
});

pestTest(
    'signatures and digests weaker than SHA-256 are refused',
    {
        'RSA-SHA1': [XMLSecurityKey.RSA_SHA1, XMLSecurityDSig.SHA256],
        'SHA-1 digest': [XMLSecurityKey.RSA_SHA256, XMLSecurityDSig.SHA1],
    },
    async (signature: string, digest: string) => {
        const workspace = await ssoWorkspace('saml');
        const connection = await ssoConnection(workspace);
        let [requestId, relay] = await ssoSamlStart(workspace);

        (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId, sigAlg: signature, digestAlg: digest }), relay))
            .assertRedirect(ssoRoot('/login'))
            .assertSessionHas('oauth_error', (message: string) => message.includes('signs the sign-in with an algorithm ServerOS doesn’t accept'));
        await assertGuest();

        [requestId, relay] = await ssoSamlStart(workspace);
        (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId, sigAlg: signature, digestAlg: digest, encrypt: ssoSpEncryptionKeys().cert }), relay))
            .assertRedirect(ssoRoot('/login'))
            .assertSessionHas('oauth_error', (message: string) => message.includes('algorithm ServerOS doesn’t accept'));

        [requestId, relay] = await ssoSamlStart(workspace);
        await WorkspaceSsoConnection.forWorkspace(workspace).update({ want_assertions_signed: false });
        (await ssoSamlPost(await ssoConnection(workspace), ssoSamlResponse(await ssoConnection(workspace), { inResponseTo: requestId, sign: 'response', sigAlg: signature, digestAlg: digest }), relay)).assertRedirect(
            ssoRoot('/login'),
        );
        await assertGuest();
    },
);

test('a decrypted assertion is checked against the schema, and InResponseTo is read from it', async () => {
    const workspace = await encryptedWorkspace();
    const connection = await ssoConnection(workspace);
    const [requestId, relay] = await ssoSamlStart(workspace);

    let xml = Buffer.from(ssoSamlResponse(connection, { inResponseTo: requestId, encrypt: ssoSpEncryptionKeys().cert }), 'base64').toString();
    xml = xml.replace(/(<samlp:Response [^>]*) InResponseTo="[^"]+"/, '$1');
    (await ssoSamlPost(connection, Buffer.from(xml).toString('base64'), relay)).assertRedirect(workspace.url());
    await assertAuthenticated();
});

test('a tampered encrypted assertion is refused', async () => {
    const workspace = await encryptedWorkspace();
    const connection = await ssoConnection(workspace);
    const [requestId, relay] = await ssoSamlStart(workspace);

    let xml = Buffer.from(ssoSamlResponse(connection, { inResponseTo: requestId, encrypt: ssoSpEncryptionKeys().cert }), 'base64').toString();
    xml = xml.replace(/(<xenc:CipherValue>)([^<]+)(<\/xenc:CipherValue><\/xenc:CipherData><\/xenc:EncryptedData>)/g, (_m, open: string, value: string, close: string) => {
        const raw = Buffer.from(value, 'base64');
        raw[20] ^= 0x01;

        return open + raw.toString('base64') + close;
    });

    (await ssoSamlPost(connection, Buffer.from(xml).toString('base64'), relay)).assertRedirect(ssoRoot('/login'));
    await assertGuest();
});

test('an encrypted assertion still needs its signature', async () => {
    const workspace = await encryptedWorkspace();
    const connection = await ssoConnection(workspace);
    const [requestId, relay] = await ssoSamlStart(workspace);

    (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId, sign: 'none', encrypt: ssoSpEncryptionKeys().cert }), relay)).assertRedirect(ssoRoot('/login'));
    await assertGuest();
});

test('rotation: the next certificate works alongside the old one, and once finished only it does', async () => {
    const workspace = await encryptedWorkspace();
    const connection = await ssoConnection(workspace);
    const old = connection.sp_encryption_certificate;
    actingAs(await ownerOf(workspace));

    (await post(ssoHost(workspace, `/settings/sso/${connection.uid}/rotation`))).assertSessionHasNoErrors();
    await connection.refresh();
    const next = String(connection.sp_encryption_next_certificate ?? '');
    expect(next).toContain('BEGIN CERTIFICATE');
    expect(next).not.toBe(old);
    expect(substrCount((await get(connection.metadataUrl())).getContent(), 'use="encryption"')).toBe(2);
    (await post(ssoHost(workspace, `/settings/sso/${connection.uid}/rotation`))).assertSessionHasErrors('rotation');
    await logout();

    for (const cert of [old, next]) {
        const [requestId, relay] = await ssoSamlStart(workspace);
        (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId, encrypt: cert }), relay)).assertRedirect(workspace.url());
        await logout();
    }

    (await actingAs(await ownerOf(workspace)).delete(ssoHost(workspace, `/settings/sso/${connection.uid}/rotation`))).assertSessionHasNoErrors();
    await connection.refresh();
    expect(connection.sp_encryption_certificate).toBe(next);
    expect(connection.sp_encryption_next_certificate).toBeNull();
    expect(substrCount((await get(connection.metadataUrl())).getContent(), 'use="encryption"')).toBe(1);
    await logout();

    let [requestId, relay] = await ssoSamlStart(workspace);
    (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId, encrypt: old }), relay)).assertRedirect(ssoRoot('/login'));
    await assertGuest();

    [requestId, relay] = await ssoSamlStart(workspace);
    (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId, encrypt: next }), relay)).assertRedirect(workspace.url());

    const actions = await Activity.query().where('workspace_id', workspace.id).pluck('action');
    expect(actions).toContain('sso.encryption_rotation_start');
    expect(actions).toContain('sso.encryption_rotation_finish');
});

test('finishing a rotation that wasn’t started says so', async () => {
    const workspace = await encryptedWorkspace();

    (await actingAs(await ownerOf(workspace)).delete(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}/rotation`))).assertSessionHasErrors('rotation');
});

test('a new SAML connection gets its own 3072-bit encryption key, kept encrypted, and requires encrypted assertions', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();

    (await actingAs(await ownerOf(workspace)).post(ssoHost(workspace, '/settings/sso'), { type: 'saml', name: 'Okta' })).assertSessionHasNoErrors();

    const connection = await ssoConnection(workspace);
    const cert = new crypto.X509Certificate(String(connection.sp_encryption_certificate));
    expect(connection.require_encrypted_assertions).toBe(true);
    expect(cert.publicKey.asymmetricKeyDetails?.modulusLength).toBe(3072);
    expect(Math.floor(Date.parse(cert.validTo) / 1000)).toBeGreaterThan(now().addYears(9).getTimestamp());
    expect(cert.checkPrivateKey(crypto.createPrivateKey(String(connection.sp_encryption_private_key)))).toBe(true);
    expect(String((await db().selectFrom('workspace_sso_connections').select('sp_encryption_private_key').executeTakeFirst())?.sp_encryption_private_key)).not.toContain('PRIVATE KEY');
    expect(connection.sp_certificate).toBeNull();

    expect(JSON.stringify((await actingAs(await ownerOf(workspace)).withSession({ 'auth.password_confirmed_at': time() }).get(ssoHost(workspace, '/settings/security'))).inertiaPage())).not.toContain('PRIVATE KEY');
});

test('the metadata keeps the signing and encryption certificates apart, with the algorithms we take', async () => {
    const workspace = await encryptedWorkspace();
    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${(await ssoConnection(workspace)).uid}`), { sign_requests: true })).assertSessionHasNoErrors();
    const connection = await ssoConnection(workspace);
    await logout();

    const xml = (await get(connection.metadataUrl())).assertOk().getContent();
    const dom = new DOMParser().parseFromString(xml, 'text/xml');
    const descriptors: Record<string, string> = {};
    for (const node of Array.from(dom.getElementsByTagNameNS('urn:oasis:names:tc:SAML:2.0:metadata', 'KeyDescriptor'))) {
        descriptors[node.getAttribute('use') ?? ''] = String(node.getElementsByTagNameNS('http://www.w3.org/2000/09/xmldsig#', 'X509Certificate').item(0)?.textContent ?? '').trim();
    }
    const algorithms: string[] = [];
    for (const node of Array.from(dom.getElementsByTagNameNS('*', 'EncryptionMethod'))) {
        algorithms.push(node.getAttribute('Algorithm') ?? '');
    }

    expect(descriptors.signing).toBe(SamlClient.normalizeCertificate(String(connection.sp_certificate)));
    expect(descriptors.encryption).toBe(SamlClient.normalizeCertificate(String(connection.sp_encryption_certificate)));
    expect(descriptors.signing).not.toBe(descriptors.encryption);
    expect(xml).toContain('Algorithm="http://www.w3.org/2009/xmlenc11#aes256-gcm"');
    expect(xml).toContain('Algorithm="http://www.w3.org/2009/xmlenc11#aes128-gcm"');
    expect(algorithms).not.toHaveLength(0);
    expect(algorithms.filter((algorithm) => algorithm.endsWith('-cbc'))).toEqual([]);
    expect(xml).toContain('Algorithm="http://www.w3.org/2001/04/xmlenc#rsa-oaep-mgf1p"');
    expect(xml).toContain(`SingleLogoutService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${connection.slsUrl()}"`);
    expect(xml).toContain('AuthnRequestsSigned="true"');
});

test('the encryption certificate downloads as PEM, for managers only', async () => {
    const workspace = await encryptedWorkspace();
    const connection = await ssoConnection(workspace);
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });

    (await actingAs(await ownerOf(workspace)).get(ssoHost(workspace, `/settings/sso/${connection.uid}/certificate`)))
        .assertOk()
        .assertHeader('Content-Type', 'application/x-pem-file')
        .assertHeader('Content-Disposition', `attachment; filename="serveros-sso-${workspace.slug}-encryption.pem"`)
        .assertContent(String(connection.sp_encryption_certificate ?? ''));
    (await actingAs(await ownerOf(workspace)).get(ssoHost(workspace, `/settings/sso/${connection.uid}/certificate?use=next`))).assertNotFound();
    (await actingAs(await ownerOf(workspace)).get(ssoHost(workspace, `/settings/sso/${connection.uid}/certificate?use=signing`))).assertNotFound();
    (await actingAs(member).get(ssoHost(workspace, `/settings/sso/${connection.uid}/certificate`))).assertForbidden();
});

test('the settings page shows each encryption certificate’s fingerprints and expiry', async () => {
    const workspace = await encryptedWorkspace();
    const connection = await ssoConnection(workspace);
    const der = Buffer.from(String(SamlClient.normalizeCertificate(String(connection.sp_encryption_certificate ?? ''))), 'base64');
    const pairs = (hex: string): string => (hex.toUpperCase().match(/.{1,2}/g) ?? []).join(':');

    (await actingAs(await ownerOf(workspace)).withSession({ 'auth.password_confirmed_at': time() }).get(ssoHost(workspace, '/settings/security'))).assertInertia((page) =>
        page
            .where('sso.connections.0.requireEncryptedAssertions', true)
            .where('sso.connections.0.encryptionCertificate.sha256', pairs(crypto.createHash('sha256').update(der).digest('hex')))
            .where('sso.connections.0.encryptionCertificate.sha1', pairs(crypto.createHash('sha1').update(der).digest('hex')))
            .has('sso.connections.0.encryptionCertificate.expiresAt')
            .where('sso.connections.0.nextEncryptionCertificate', null),
    );
});

test('turning the requirement off is a change that needs a new test sign-in', async () => {
    const workspace = await encryptedWorkspace();
    const connection = await ssoConnection(workspace);

    (await actingAs(await ownerOf(workspace)).put(ssoHost(workspace, `/settings/sso/${connection.uid}`), { require_encrypted_assertions: false })).assertSessionHasNoErrors();

    expect((await connection.fresh())!.require_encrypted_assertions).toBe(false);
    expect((await connection.fresh())!.tested_at).toBeNull();
});

test('a SAML test sign-in says whether the assertion was encrypted', async () => {
    const workspace = await encryptedWorkspace({ tested_at: null });
    const connection = await ssoConnection(workspace);
    actingAs(await ownerOf(workspace));
    const [requestId, relay] = await ssoSamlStart(workspace, `?test=1&connection=${connection.uid}`);

    const result = await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId, encrypt: ssoSpEncryptionKeys().cert }), relay);

    (await actingAs(await ownerOf(workspace)).withSession({ 'auth.password_confirmed_at': time() }).get(ssoHost(workspace, `/settings/security?${ssoQueryString(result.headers.get('location'))}`))).assertInertia(
        (page) => page.where('sso.test.ok', true).where('sso.test.encrypted', true).where('sso.test.connection', connection.uid),
    );
});

test('a connection made before keys existed gets them the first time it needs them', async () => {
    const workspace = await ssoWorkspace('saml', { sp_encryption_certificate: null, sp_encryption_private_key: null });
    const connection = await ssoConnection(workspace);

    (await get(connection.metadataUrl())).assertOk().assertSee('use="encryption"', false);
    expect((await connection.fresh())!.sp_encryption_certificate).toContain('BEGIN CERTIFICATE');
});

test('rotation and its activity lines read as sentences under Security', async () => {
    for (const action of ['sso.encryption_rotation_start', 'sso.encryption_rotation_finish']) {
        expect(ActivityLine.describe(new Activity({ action, subject: 'Okta' }), true).verb).not.toBe(action);
        expect(ActivityGroups.of(action)).toBe('security');
    }
    expect(WorkspaceSsoConnection.describePem(ssoSpEncryptionKeys().cert).sha256).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
});

test('finishing a rotation with nothing next throws', async () => {
    const workspace = await encryptedWorkspace();

    await expect(ssoMake(SamlClient).finishRotation(await ssoConnection(workspace))).rejects.toThrow(SsoException);
});

test('keys made by another request in the meantime are used, not made again', async () => {
    const workspace = await ssoWorkspace('saml', { sp_encryption_certificate: null, sp_encryption_private_key: null });
    const stale = await ssoConnection(workspace);
    expect(stale.sp_encryption_certificate).toBeNull();

    await ssoMake(SamlClient).ensureKeys(await ssoConnection(workspace));
    const saved = (await ssoConnection(workspace)).sp_encryption_certificate;

    await ssoMake(SamlClient).ensureKeys(stale);

    expect(stale.sp_encryption_certificate).toBe(saved);
    expect((await ssoConnection(workspace)).sp_encryption_certificate).toBe(saved);
});

test('connections made before encryption existed don’t require it; new ones do', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const insert = async (owner: Workspace, uid: string): Promise<number> => {
        const stamp = now().toDateTimeString();
        const result = await db()
            .insertInto('workspace_sso_connections')
            .values({ workspace_id: owner.id, uid, type: 'saml', name: 'Okta', created_at: stamp, updated_at: stamp } as never)
            .executeTakeFirst();

        return Number(result.insertId);
    };
    const requires = async (id: number): Promise<boolean> =>
        Boolean((await db().selectFrom('workspace_sso_connections').select('require_encrypted_assertions').where('id', '=', id).executeTakeFirst())?.require_encrypted_assertions);
    const id = await insert(workspace, 'a'.repeat(24));

    expect(await requires(id)).toBe(true);
    // The PHP test reads the migration's source for default(false), then default(true)->change():
    // a connection that was there before the column keeps false, one made after gets true. Here
    // the migration is run over a connection made before it instead.
    await completeSso.down!(db());
    const before = await insert(await WorkspaceFactory.new().create(), 'b'.repeat(24));
    await completeSso.up(db());
    expect(await requires(before)).toBe(false);
    expect(await requires(await insert(workspace, 'c'.repeat(24)))).toBe(true);
});
