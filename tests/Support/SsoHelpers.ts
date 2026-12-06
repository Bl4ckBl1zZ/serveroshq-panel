/**
 * tests/SsoHelpers.php: workspaces with an SSO connection, a fake identity provider, and real
 * signed (and encrypted) SAML responses and JWTs to sign in with.
 *
 *   const workspace = await ssoWorkspace('saml');
 *   const [requestId, relay] = await ssoSamlStart(workspace);
 *   (await ssoSamlPost(connection, ssoSamlResponse(connection, { inResponseTo: requestId }), relay)).assertRedirect(workspace.url());
 *
 *   ssoFakeOidc();                                      // discovery, keys, token and userinfo on SSO_ISSUER
 *   (await ssoOidcSignIn(workspace, { groups: ['ops'] })).assertRedirect(workspace.url());
 *
 * `$GLOBALS['ssoJwks']` and friends are `ssoGlobals.ssoJwks`; PHP's `$this` argument is gone
 * (the harness requests are module functions). Keys are made once per process, like the PHP
 * helpers' `static` caches; certificates are self-signed X.509 built here (node:crypto has no
 * certificate builder). Signatures use xml-crypto (exclusive c14n, enveloped), encryption
 * node:crypto (AES-GCM or CBC content, RSA-OAEP or RSA 1.5 key transport), like xmlseclibs.
 */
import crypto from 'node:crypto';
import { isIP } from 'node:net';
import zlib from 'node:zlib';
import { DOMParser } from '@xmldom/xmldom';
import { SignedXml } from 'xml-crypto';
import { Plan } from '@/server/enums/Plan';
import { Http, httpBuildQuery, parseStr, type Request as HttpRequest } from '@/server/httpClient';
import { urlencode } from '@/server/httpClient/php';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceSsoConnection } from '@/server/sso/models/WorkspaceSsoConnection';
import { SsoResolver } from '@/server/sso/SsoResolver';
import { WorkspaceFactory } from '@tests/factories';
import { get, post, type TestResponse } from '@tests/harness';

type Bag = Record<string, unknown>;

export const SSO_ISSUER = 'https://idp.example.com';
export const SSO_IDP_ENTITY = 'https://idp.example.com/saml';

/** RobRichards\XMLSecLibs\XMLSecurityKey's algorithm constants. */
export const XMLSecurityKey = {
    TRIPLEDES_CBC: 'http://www.w3.org/2001/04/xmlenc#tripledes-cbc',
    AES128_CBC: 'http://www.w3.org/2001/04/xmlenc#aes128-cbc',
    AES192_CBC: 'http://www.w3.org/2001/04/xmlenc#aes192-cbc',
    AES256_CBC: 'http://www.w3.org/2001/04/xmlenc#aes256-cbc',
    AES128_GCM: 'http://www.w3.org/2009/xmlenc11#aes128-gcm',
    AES192_GCM: 'http://www.w3.org/2009/xmlenc11#aes192-gcm',
    AES256_GCM: 'http://www.w3.org/2009/xmlenc11#aes256-gcm',
    RSA_1_5: 'http://www.w3.org/2001/04/xmlenc#rsa-1_5',
    RSA_OAEP_MGF1P: 'http://www.w3.org/2001/04/xmlenc#rsa-oaep-mgf1p',
    RSA_OAEP: 'http://www.w3.org/2009/xmlenc11#rsa-oaep',
    RSA_SHA1: 'http://www.w3.org/2000/09/xmldsig#rsa-sha1',
    RSA_SHA256: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
    RSA_SHA384: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha384',
    RSA_SHA512: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha512',
} as const;

/** RobRichards\XMLSecLibs\XMLSecurityDSig's digest and canonicalization constants. */
export const XMLSecurityDSig = {
    SHA1: 'http://www.w3.org/2000/09/xmldsig#sha1',
    SHA256: 'http://www.w3.org/2001/04/xmlenc#sha256',
    SHA384: 'http://www.w3.org/2001/04/xmldsig-more#sha384',
    SHA512: 'http://www.w3.org/2001/04/xmlenc#sha512',
    C14N: 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315',
    EXC_C14N: 'http://www.w3.org/2001/10/xml-exc-c14n#',
} as const;

const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';
const MGF1_SHA256 = 'http://www.w3.org/2009/xmlenc11#mgf1sha256';

export interface SsoKeyPair {
    cert: string;
    key: string;
}

export interface SsoOidcKey {
    private: string;
    jwk: { kty: string; use: string; alg: string; kid: string; n: string; e: string };
}

// ------------------------------------------------------------------ workspaces and URLs

export async function ssoWorkspace(type = 'oidc', connection: Bag = {}, plan: Plan = Plan.Business, domain = 'acme.com'): Promise<Workspace> {
    const workspace = await WorkspaceFactory.new().onPlan(plan).create();
    const emailDomain = await workspace.emailDomains().create({ domain });
    await emailDomain.forceFill({ verified_at: now() }).save();

    const model = await WorkspaceSsoConnection.forWorkspace(workspace).create({ type, name: type === 'saml' ? 'Okta' : 'Acme IdP' });
    await model.domains().attach(emailDomain);
    await model
        .forceFill(
            type === 'saml'
                ? {
                      idp_entity_id: SSO_IDP_ENTITY,
                      idp_sso_url: 'https://idp.example.com/saml/sso',
                      idp_certificates: [ssoCertBody(ssoSamlKeys())],
                      sp_encryption_certificate: ssoSpEncryptionKeys().cert,
                      sp_encryption_private_key: ssoSpEncryptionKeys().key,
                      require_encrypted_assertions: false,
                  }
                : {
                      issuer: SSO_ISSUER,
                      client_id: 'serveros-client',
                      client_secret: 'shh-secret',
                  },
        )
        .forceFill({ enabled: true, tested_at: now(), ...connection })
        .save();

    return workspace.refresh();
}

export function ssoConnection(workspace: Workspace): Promise<WorkspaceSsoConnection> {
    return WorkspaceSsoConnection.forWorkspace(workspace).firstOrFail();
}

export function ssoHost(workspace: Workspace, path: string): string {
    return workspace.url(path);
}

export function ssoRoot(path: string): string {
    return String(config('app.url') ?? '').replace(/\/+$/, '') + path;
}

/**
 * app(X::class) for the SSO services (SamlClient, OidcClient, SessionKiller...): the container's
 * instance under X.phpClass (a fake, when the test put one there), else a new X.
 */
export function ssoMake<T>(type: { phpClass: string; new (): T }): T {
    return app.make<T>(type.phpClass, () => new type());
}

/** parse_str(parse_url($url, PHP_URL_QUERY), $params). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- parse_str's values are strings or nested arrays, read as either
export function ssoQueryOf(url: string | null | undefined): Record<string, any> {
    const value = String(url ?? '');
    const at = value.indexOf('?');
    return parseStr(at === -1 ? '' : value.slice(at + 1).split('#')[0]);
}

/** parse_url($url, PHP_URL_QUERY). */
export function ssoQueryString(url: string | null | undefined): string {
    const value = String(url ?? '');
    const at = value.indexOf('?');
    return at === -1 ? '' : value.slice(at + 1).split('#')[0];
}

// ------------------------------------------------------------------ DNS

class FakeSsoResolver extends SsoResolver {
    constructor(private readonly answers: Record<string, string[]>) {
        super();
    }

    override async lookup(host: string): Promise<string[]> {
        host = host.replace(/^[[\]]+|[[\]]+$/g, '');

        return (Object.hasOwn(this.answers, host) ? this.answers[host] : null) ?? (isIP(host) !== 0 ? [host] : ['93.184.216.34']);
    }
}

/** Every host resolves to a public address (or what `answers` says), so SsoHttp needs no DNS. */
export function ssoFakeDns(answers: Record<string, string[]> = {}): void {
    app.instance(SsoResolver.phpClass, new FakeSsoResolver(answers));
}

// ------------------------------------------------------------------ OpenID Connect

const oidcKeys = new Map<string, SsoOidcKey>();

export function ssoOidcKeys(kid = 'key-1'): SsoOidcKey {
    let keys = oidcKeys.get(kid);
    if (keys === undefined) {
        const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
        const jwk = publicKey.export({ format: 'jwk' });
        keys = {
            private: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
            jwk: { kty: 'RSA', use: 'sig', alg: 'RS256', kid, n: String(jwk.n), e: String(jwk.e) },
        };
        oidcKeys.set(kid, keys);
    }

    return keys;
}

const b64url = (data: string | Buffer): string => Buffer.from(data).toString('base64url');

function jwtSignature(alg: string, input: string, key: string): Buffer {
    const data = Buffer.from(input);
    const bits = alg.slice(2);
    switch (alg) {
        case 'HS256':
        case 'HS384':
        case 'HS512':
            return crypto.createHmac(`sha${bits}`, key).update(data).digest();
        case 'RS256':
        case 'RS384':
        case 'RS512':
            return crypto.sign(`sha${bits}`, data, key);
        case 'PS256':
        case 'PS384':
        case 'PS512':
            return crypto.sign(`sha${bits}`, data, { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST });
        case 'ES256':
        case 'ES384':
            return crypto.sign(`sha${bits}`, data, { key, dsaEncoding: 'ieee-p1363' });
        case 'EdDSA':
            return crypto.sign(null, data, key);
        default:
            throw new Error(`Algorithm not supported: ${alg}`);
    }
}

/** Firebase\JWT\JWT::encode($payload, $key, $alg, $keyId, $head). */
export function ssoJwt(payload: Bag, key: string, alg: string, keyId: string | null = null, head: Bag | null = null): string {
    const header: Bag = { typ: 'JWT', ...(head ?? {}) };
    header.alg = alg;
    if (keyId !== null) header.kid = keyId;
    const signing = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;

    return `${signing}.${b64url(jwtSignature(alg, signing, key))}`;
}

/** PHP's array `+`: the keys of `a`, then those of `b` that `a` doesn't have. */
function plus(a: Bag, b: Bag): Bag {
    const out: Bag = { ...a };
    for (const [key, value] of Object.entries(b)) if (!Object.hasOwn(out, key)) out[key] = value;
    return out;
}

const withoutNulls = (claims: Bag): Bag => Object.fromEntries(Object.entries(claims).filter(([, value]) => value !== null && value !== undefined));

export function ssoIdToken(claims: Bag, kid = 'key-1', alg = 'RS256'): string {
    claims = plus(claims, {
        iss: SSO_ISSUER,
        aud: 'serveros-client',
        sub: 'idp-user-1',
        email: 'ada@acme.com',
        name: 'Ada Lovelace',
        iat: now().getTimestamp(),
        exp: now().addMinutes(5).getTimestamp(),
    });

    return ssoJwt(withoutNulls(claims), ssoOidcKeys(kid).private, alg, kid);
}

/** $GLOBALS['ssoJwks'], ['ssoTokenAnswer'] and ['ssoUserinfo']: what the fake provider answers. */
export const ssoGlobals: {
    ssoJwks: Bag[];
    ssoTokenAnswer: (request: HttpRequest) => Bag | unknown[];
    ssoUserinfo: Bag;
} = {
    ssoJwks: [],
    ssoTokenAnswer: () => [],
    ssoUserinfo: {},
};

export function ssoFakeOidc(): void {
    ssoFakeDns();
    ssoGlobals.ssoJwks = [ssoOidcKeys().jwk];
    ssoGlobals.ssoTokenAnswer = () => [];
    ssoGlobals.ssoUserinfo = { sub: 'idp-user-1', email: 'ada@acme.com' };

    Http.fake((request: HttpRequest) => {
        switch (request.url()) {
            case `${SSO_ISSUER}/.well-known/openid-configuration`:
                return Http.response({
                    issuer: SSO_ISSUER,
                    authorization_endpoint: `${SSO_ISSUER}/authorize`,
                    token_endpoint: `${SSO_ISSUER}/token`,
                    jwks_uri: `${SSO_ISSUER}/jwks`,
                    userinfo_endpoint: `${SSO_ISSUER}/userinfo`,
                    token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
                });
            case `${SSO_ISSUER}/jwks`:
                return Http.response({ keys: ssoGlobals.ssoJwks });
            case `${SSO_ISSUER}/token`:
                return Http.response(ssoGlobals.ssoTokenAnswer(request));
            case `${SSO_ISSUER}/userinfo`:
                return Http.response(ssoGlobals.ssoUserinfo);
            default:
                return Http.response('not found', 404);
        }
    });
}

/** Start at /sso/{slug}, have the provider answer with an ID token for `claims`, and come back to the callback. */
export async function ssoOidcSignIn(workspace: Workspace, claims: Bag = {}, query = '', kid = 'key-1', token: string | null = null): Promise<TestResponse> {
    const start = await get(ssoRoot(`/sso/${workspace.slug}${query}`));
    start.assertRedirect();
    const params = ssoQueryOf(start.headers.get('location'));

    ssoGlobals.ssoTokenAnswer = () => ({ access_token: 'at', token_type: 'Bearer', id_token: token ?? ssoIdToken(plus(claims, { nonce: params.nonce }), kid) });

    return get(`${params.redirect_uri}?${httpBuildQuery({ state: params.state, code: 'the-code' })}`);
}

/** A back-channel logout token (OpenID Connect Back-Channel Logout 1.0), signed with ssoOidcKeys(kid). */
export function ssoLogoutToken(claims: Bag = {}, kid = 'key-1', header: Bag = { typ: 'logout+jwt' }): string {
    claims = plus(claims, {
        iss: SSO_ISSUER,
        aud: 'serveros-client',
        iat: now().getTimestamp(),
        jti: Str.random(20),
        sid: 'kc-session-1',
        events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
    });

    return ssoJwt(withoutNulls(claims), ssoOidcKeys(kid).private, 'RS256', kid, header);
}

// ------------------------------------------------------------------ keys and certificates

function derLength(length: number): Buffer {
    if (length < 0x80) return Buffer.from([length]);
    const bytes: number[] = [];
    for (let n = length; n > 0; n = Math.floor(n / 256)) bytes.unshift(n & 0xff);

    return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, ...parts: Buffer[]): Buffer {
    const body = Buffer.concat(parts);

    return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}

function oid(dotted: string): Buffer {
    const arcs = dotted.split('.').map(Number);
    const bytes = [arcs[0] * 40 + arcs[1]];
    for (const arc of arcs.slice(2)) {
        const chunk = [arc & 0x7f];
        for (let n = Math.floor(arc / 128); n > 0; n = Math.floor(n / 128)) chunk.unshift((n & 0x7f) | 0x80);
        bytes.push(...chunk);
    }

    return tlv(0x06, Buffer.from(bytes));
}

/** UTCTime before 2050, GeneralizedTime from then on (RFC 5280 4.1.2.5). */
function derTime(at: Date): Buffer {
    const digits = at.toISOString().replace(/[-:T]/g, '').slice(0, 14);

    return at.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(`${digits.slice(2)}Z`)) : tlv(0x18, Buffer.from(`${digits}Z`));
}

/** openssl_pkey_new + openssl_csr_new + openssl_csr_sign: an RSA key and a self-signed SHA-256 certificate for CN=`commonName`. */
function selfSigned(commonName: string, bits: number, days: number): SsoKeyPair {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: bits });
    const serial = crypto.randomBytes(8);
    serial[0] = (serial[0] & 0x7f) | 0x01;
    const sha256WithRsa = tlv(0x30, oid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00]));
    const name = tlv(0x30, tlv(0x31, tlv(0x30, oid('2.5.4.3'), tlv(0x0c, Buffer.from(commonName.slice(0, 64), 'utf8')))));
    // A day back, so a test clock a moment behind the real one still finds it valid.
    const issued = Date.now() - 86_400_000;
    const tbs = tlv(
        0x30,
        tlv(0xa0, tlv(0x02, Buffer.from([2]))),
        tlv(0x02, serial),
        sha256WithRsa,
        name,
        tlv(0x30, derTime(new Date(issued)), derTime(new Date(issued + (days + 1) * 86_400_000))),
        name,
        publicKey.export({ type: 'spki', format: 'der' }),
    );
    const signature = crypto.sign('sha256', tbs, privateKey);
    const der = tlv(0x30, tbs, sha256WithRsa, tlv(0x03, Buffer.from([0]), signature));
    const body = (der.toString('base64').match(/.{1,64}/g) ?? []).join('\n');

    return {
        cert: `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`,
        key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    };
}

const spEncryptionPairs = new Map<string, SsoKeyPair>();

/** The SP's encryption key pair, like SamlClient::generateKeyPair("ServerOS test {$name}", 2048). */
export function ssoSpEncryptionKeys(name = 'sp'): SsoKeyPair {
    let pair = spEncryptionPairs.get(name);
    if (pair === undefined) {
        pair = selfSigned(`ServerOS test ${name}`, 2048, 3650);
        spEncryptionPairs.set(name, pair);
    }

    return pair;
}

const samlPairs = new Map<string, SsoKeyPair>();

/** An IdP's signing key pair. */
export function ssoSamlKeys(name = 'idp'): SsoKeyPair {
    let pair = samlPairs.get(name);
    if (pair === undefined) {
        pair = selfSigned(`Test ${name}`, 2048, 365);
        samlPairs.set(name, pair);
    }

    return pair;
}

/** The certificate without its armour or line breaks, as idp_certificates keeps it. */
export function ssoCertBody(pair: SsoKeyPair): string {
    return pair.cert.replace(/-----(BEGIN|END) CERTIFICATE-----|\s+/g, '');
}

// ------------------------------------------------------------------ SAML

export interface SsoSamlOptions {
    nameId?: string;
    email?: string | null;
    groups?: string[];
    roles?: string[];
    inResponseTo?: string | null;
    audience?: string;
    destination?: string;
    recipient?: string;
    issuer?: string;
    notBefore?: number;
    notOnOrAfter?: number;
    assertionId?: string;
    sign?: 'assertion' | 'response' | 'none';
    keys?: SsoKeyPair;
    attributes?: Record<string, string[]>;
    sessionIndex?: string;
    encrypt?: string | null;
    dataAlg?: string;
    keyAlg?: string;
    digest?: string | null;
    mgf?: string | null;
    sigAlg?: string;
    digestAlg?: string;
}

/** PHP's time(): the real clock (Carbon's test clock doesn't move it), as the PHP helpers and tests use for SAML and some tokens. */
export const time = (): number => Math.floor(Date.now() / 1000);

/** gmdate('Y-m-d\TH:i:s\Z', $at). */
const samlTime = (at: number): string => new Date(at * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** htmlspecialchars() with PHP 8's defaults. */
function h(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

/** A SAML Response from the IdP to the connection's ACS, base64 like the POST binding sends it. */
export function ssoSamlResponse(connection: WorkspaceSsoConnection, o: SsoSamlOptions = {}): string {
    const nowAt = time();
    const acs = connection.acsUrl();
    const issuer = o.issuer ?? SSO_IDP_ENTITY;
    const inResponseTo = o.inResponseTo ?? null;
    const irt = inResponseTo === null ? '' : ` InResponseTo="${inResponseTo}"`;
    const notBefore = o.notBefore ?? nowAt - 60;
    const notOnOrAfter = o.notOnOrAfter ?? nowAt + 300;
    const assertionId = o.assertionId ?? `_a${Str.random(32)}`;
    const keys = o.keys ?? ssoSamlKeys();
    const sign = o.sign ?? 'assertion';

    const attributes =
        o.attributes ??
        (Object.fromEntries(
            Object.entries({
                email: 'email' in o ? (o.email === null || o.email === undefined ? null : [o.email]) : ['ada@acme.com'],
                displayName: ['Ada Lovelace'],
                groups: o.groups ?? [],
            }).filter(([, values]) => values !== null && values.length > 0),
        ) as Record<string, string[]>);
    let attributeXml = '';
    for (const [name, values] of Object.entries(attributes)) {
        attributeXml += `<saml:Attribute Name="${h(name)}" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:basic">`;
        for (const value of values) attributeXml += `<saml:AttributeValue xsi:type="xs:string">${h(value)}</saml:AttributeValue>`;
        attributeXml += '</saml:Attribute>';
    }
    for (const role of o.roles ?? []) {
        attributeXml += `<saml:Attribute Name="Role"><saml:AttributeValue xsi:type="xs:string">${h(role)}</saml:AttributeValue></saml:Attribute>`;
    }

    let assertion =
        `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ID="${assertionId}" Version="2.0" IssueInstant="${samlTime(nowAt)}">` +
        `<saml:Issuer>${issuer}</saml:Issuer>` +
        `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${h(o.nameId ?? 'ada@acme.com')}</saml:NameID>` +
        `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="${samlTime(notOnOrAfter)}" Recipient="${o.recipient ?? acs}"${irt}/></saml:SubjectConfirmation></saml:Subject>` +
        `<saml:Conditions NotBefore="${samlTime(notBefore)}" NotOnOrAfter="${samlTime(notOnOrAfter)}"><saml:AudienceRestriction><saml:Audience>${o.audience ?? connection.spEntityId()}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
        `<saml:AuthnStatement AuthnInstant="${samlTime(nowAt)}" SessionIndex="${o.sessionIndex ?? '_s1'}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
        (attributeXml === '' ? '' : `<saml:AttributeStatement>${attributeXml}</saml:AttributeStatement>`) +
        '</saml:Assertion>';

    const sigAlg = o.sigAlg ?? XMLSecurityKey.RSA_SHA256;
    const digestAlg = o.digestAlg ?? XMLSecurityDSig.SHA256;
    if (sign === 'assertion') {
        assertion = ssoSignXml(assertion, keys, sigAlg, digestAlg);
    }
    if (o.encrypt !== undefined && o.encrypt !== null) {
        assertion = `<saml:EncryptedAssertion>${ssoEncryptXml(assertion, o.encrypt, o.dataAlg ?? XMLSecurityKey.AES256_GCM, o.keyAlg ?? XMLSecurityKey.RSA_OAEP_MGF1P, o.digest ?? null, o.mgf ?? null)}</saml:EncryptedAssertion>`;
    }

    let response =
        `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_r${Str.random(32)}" Version="2.0" IssueInstant="${samlTime(nowAt)}" Destination="${o.destination ?? acs}"${irt}>` +
        `<saml:Issuer>${issuer}</saml:Issuer>` +
        '<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>' +
        assertion +
        '</samlp:Response>';

    if (sign === 'response') {
        response = ssoSignXml(response, keys, sigAlg, digestAlg);
    }

    return Buffer.from(response).toString('base64');
}

/** RSA-SHA384 and a SHA-384 digest, which xmlseclibs has and xml-crypto doesn't ship. */
const extraSignatureAlgorithms = {
    [XMLSecurityKey.RSA_SHA384]: class {
        getSignature = (signedInfo: crypto.BinaryLike, privateKey: crypto.KeyLike): string => crypto.createSign('RSA-SHA384').update(signedInfo).sign(privateKey, 'base64');
        verifySignature = (material: string, key: crypto.KeyLike, signatureValue: string): boolean => crypto.createVerify('RSA-SHA384').update(material).verify(key, signatureValue, 'base64');
        getAlgorithmName = (): string => XMLSecurityKey.RSA_SHA384;
    },
};
const extraHashAlgorithms = {
    [XMLSecurityDSig.SHA384]: class {
        getHash = (xml: string): string => crypto.createHash('sha384').update(xml, 'utf8').digest('base64');
        getAlgorithmName = (): string => XMLSecurityDSig.SHA384;
    },
};

/**
 * XMLSecurityDSig as the helper uses it: exclusive c14n, an enveloped signature over the root
 * (by its ID), the certificate in KeyInfo, and the Signature right after the root's Issuer.
 */
export function ssoSignXml(xml: string, keys: SsoKeyPair, sigAlg: string = XMLSecurityKey.RSA_SHA256, digestAlg: string = XMLSecurityDSig.SHA256): string {
    const signer = new SignedXml({
        privateKey: keys.key,
        publicCert: keys.cert,
        signatureAlgorithm: sigAlg,
        canonicalizationAlgorithm: XMLSecurityDSig.EXC_C14N,
        idAttribute: 'ID',
    });
    Object.assign(signer.SignatureAlgorithms, extraSignatureAlgorithms);
    Object.assign(signer.HashAlgorithms, extraHashAlgorithms);
    signer.addReference({ xpath: '/*', transforms: [ENVELOPED, XMLSecurityDSig.EXC_C14N], digestAlgorithm: digestAlg });

    const root = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
    const hasIssuer = root !== null && Array.from(root.childNodes as unknown as ArrayLike<{ nodeType: number; localName?: string | null }>).some((child) => child.nodeType === 1 && child.localName === 'Issuer');
    signer.computeSignature(xml, {
        prefix: 'ds',
        location: hasIssuer ? { reference: "/*/*[local-name(.)='Issuer'][1]", action: 'after' } : { reference: '/*', action: 'append' },
    });

    return signer.getSignedXml();
}

/** Start a SAML sign-in at /sso/{slug}: the AuthnRequest's ID and the RelayState. */
export async function ssoSamlStart(workspace: Workspace, query = ''): Promise<[string, string]> {
    const start = await get(ssoRoot(`/sso/${workspace.slug}${query}`));
    start.assertRedirect();
    const params = ssoQueryOf(start.headers.get('location'));
    const xml = gzinflate(String(params.SAMLRequest));
    const match = /ID="([^"]+)"/.exec(xml);

    return [match?.[1] ?? '', String(params.RelayState)];
}

/** POST the response to the ACS (a 303 out of the session-less route), then follow it in the browser's session. */
export async function ssoSamlPost(connection: WorkspaceSsoConnection, response: string, relay: string | null = null): Promise<TestResponse> {
    const data: Record<string, string> = {};
    if (response) data.SAMLResponse = response;
    if (relay) data.RelayState = relay;
    const acs = await post(connection.acsUrl(), data);
    acs.assertStatus(303);

    return get(String(acs.headers.get('location') ?? ''));
}

const CIPHERS: Record<string, { cipher: string; keyBytes: number; ivBytes: number; gcm: boolean }> = {
    [XMLSecurityKey.AES128_GCM]: { cipher: 'aes-128-gcm', keyBytes: 16, ivBytes: 12, gcm: true },
    [XMLSecurityKey.AES192_GCM]: { cipher: 'aes-192-gcm', keyBytes: 24, ivBytes: 12, gcm: true },
    [XMLSecurityKey.AES256_GCM]: { cipher: 'aes-256-gcm', keyBytes: 32, ivBytes: 12, gcm: true },
    [XMLSecurityKey.AES128_CBC]: { cipher: 'aes-128-cbc', keyBytes: 16, ivBytes: 16, gcm: false },
    [XMLSecurityKey.AES192_CBC]: { cipher: 'aes-192-cbc', keyBytes: 24, ivBytes: 16, gcm: false },
    [XMLSecurityKey.AES256_CBC]: { cipher: 'aes-256-cbc', keyBytes: 32, ivBytes: 16, gcm: false },
    [XMLSecurityKey.TRIPLEDES_CBC]: { cipher: 'des-ede3-cbc', keyBytes: 24, ivBytes: 8, gcm: false },
};

/** XMLSecurityKey::encryptData: IV, ciphertext and (GCM) the 16-byte tag; CBC pads like xmlseclibs (PKCS#7). */
function encryptContent(dataAlg: string, key: Buffer, plaintext: Buffer): Buffer {
    const spec = CIPHERS[dataAlg];
    const iv = crypto.randomBytes(spec.ivBytes);
    if (spec.gcm) {
        const cipher = crypto.createCipheriv(spec.cipher as crypto.CipherGCMTypes, key, iv, { authTagLength: 16 });
        const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);

        return Buffer.concat([iv, encrypted, cipher.getAuthTag()]);
    }
    const cipher = crypto.createCipheriv(spec.cipher, key, iv);

    return Buffer.concat([iv, cipher.update(plaintext), cipher.final()]);
}

/** MGF1 (RFC 8017 B.2.1). */
function mgf1(seed: Buffer, length: number, hash: string): Buffer {
    const chunks: Buffer[] = [];
    for (let counter = 0, total = 0; total < length; counter++) {
        const c = Buffer.alloc(4);
        c.writeUInt32BE(counter);
        const chunk = crypto.createHash(hash).update(seed).update(c).digest();
        chunks.push(chunk);
        total += chunk.length;
    }

    return Buffer.concat(chunks).subarray(0, length);
}

/** RSAES-OAEP (RFC 8017 7.1.1) with any digest and MGF1 digest, which node's oaepHash can't mix. */
function oaepEncrypt(publicKey: crypto.KeyObject, message: Buffer, hash: string, mgfHash: string): Buffer {
    const k = (publicKey.asymmetricKeyDetails?.modulusLength ?? 2048) / 8;
    const lHash = crypto.createHash(hash).digest();
    const hLen = lHash.length;
    const db = Buffer.concat([lHash, Buffer.alloc(k - message.length - 2 * hLen - 2), Buffer.from([0x01]), message]);
    const seed = crypto.randomBytes(hLen);
    const dbMask = mgf1(seed, db.length, mgfHash);
    const maskedDb = Buffer.from(db.map((byte, i) => byte ^ dbMask[i]));
    const seedMask = mgf1(maskedDb, hLen, mgfHash);
    const maskedSeed = Buffer.from(seed.map((byte, i) => byte ^ seedMask[i]));

    return crypto.publicEncrypt({ key: publicKey, padding: crypto.constants.RSA_NO_PADDING }, Buffer.concat([Buffer.from([0x00]), maskedSeed, maskedDb]));
}

/** An xenc:EncryptedData for `element`, its session key wrapped to the certificate's key. */
export function ssoEncryptXml(element: string, certPem: string, dataAlg: string, keyAlg: string, digest: string | null = null, mgf: string | null = null): string {
    const sessionKey = crypto.randomBytes(CIPHERS[dataAlg].keyBytes);
    const cipher = encryptContent(dataAlg, sessionKey, Buffer.from(element)).toString('base64');

    const publicKey = crypto.createPublicKey(certPem);
    let wrapped: Buffer;
    if (keyAlg === XMLSecurityKey.RSA_1_5) {
        wrapped = crypto.publicEncrypt({ key: publicKey, padding: crypto.constants.RSA_PKCS1_PADDING }, sessionKey);
    } else {
        const hash = digest === 'http://www.w3.org/2001/04/xmlenc#sha256' ? 'sha256' : digest === 'http://www.w3.org/2001/04/xmlenc#sha512' ? 'sha512' : 'sha1';
        wrapped = oaepEncrypt(publicKey, sessionKey, hash, mgf === MGF1_SHA256 ? 'sha256' : 'sha1');
    }
    const digestXml =
        (digest !== null ? `<ds:DigestMethod Algorithm="${digest}"/>` : '') + (mgf !== null ? `<xenc11:MGF xmlns:xenc11="http://www.w3.org/2009/xmlenc11#" Algorithm="${mgf}"/>` : '');

    return (
        '<xenc:EncryptedData xmlns:xenc="http://www.w3.org/2001/04/xmlenc#" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" Type="http://www.w3.org/2001/04/xmlenc#Element">' +
        `<xenc:EncryptionMethod Algorithm="${dataAlg}"/>` +
        `<ds:KeyInfo><xenc:EncryptedKey><xenc:EncryptionMethod Algorithm="${keyAlg}">${digestXml}</xenc:EncryptionMethod>` +
        `<xenc:CipherData><xenc:CipherValue>${wrapped.toString('base64')}</xenc:CipherValue></xenc:CipherData></xenc:EncryptedKey></ds:KeyInfo>` +
        `<xenc:CipherData><xenc:CipherValue>${cipher}</xenc:CipherValue></xenc:CipherData>` +
        '</xenc:EncryptedData>'
    );
}

// ------------------------------------------------------------------ SAML logout (redirect binding)

/** gzdeflate() then base64: a message for the redirect binding. */
export function ssoDeflate(xml: string): string {
    return zlib.deflateRawSync(Buffer.from(xml)).toString('base64');
}

/** base64_decode() then gzinflate(). */
export function gzinflate(base64: string): string {
    return zlib.inflateRawSync(Buffer.from(base64, 'base64')).toString('utf8');
}

/** PHP's urlencode(). */
export { urlencode };

/** openssl_sign($query, $signature, $key, OPENSSL_ALGO_SHA256): the redirect binding's signature, base64. */
export function ssoSignQuery(query: string, key: string, algorithm = 'sha256'): string {
    return crypto.sign(algorithm, Buffer.from(query), key).toString('base64');
}

export interface SsoLogoutRequestOptions {
    id?: string;
    issueInstant?: number;
    sessionIndexes?: string[];
    destination?: string;
    issuer?: string;
    nameId?: string;
    sign?: boolean;
    keys?: SsoKeyPair;
}

/** A LogoutRequest from the IdP to the connection's SLS, on the redirect binding, signed unless `sign: false`. */
export function ssoLogoutRequestUrl(connection: WorkspaceSsoConnection, o: SsoLogoutRequestOptions = {}): string {
    const xml = ssoLogoutRequestXml(connection, o);
    let query = `SAMLRequest=${urlencode(ssoDeflate(xml))}&RelayState=${urlencode('relay-1')}&SigAlg=${urlencode(XMLSecurityKey.RSA_SHA256)}`;
    if ((o.sign ?? true) === true) {
        query += `&Signature=${urlencode(ssoSignQuery(query, (o.keys ?? ssoSamlKeys()).key))}`;
    }

    return `${connection.slsUrl()}?${query}`;
}

export function ssoLogoutRequestXml(connection: WorkspaceSsoConnection, o: SsoLogoutRequestOptions = {}): string {
    const t = samlTime(o.issueInstant ?? time());
    let indexes = '';
    for (const index of o.sessionIndexes ?? ['_idp-session-9']) indexes += `<samlp:SessionIndex>${index}</samlp:SessionIndex>`;

    return (
        `<samlp:LogoutRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${o.id ?? `_lr${Str.random(24)}`}" Version="2.0" IssueInstant="${t}" Destination="${o.destination ?? connection.slsUrl()}">` +
        `<saml:Issuer>${o.issuer ?? SSO_IDP_ENTITY}</saml:Issuer>` +
        `<saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${o.nameId ?? 'ada@acme.com'}</saml:NameID>` +
        indexes +
        '</samlp:LogoutRequest>'
    );
}
