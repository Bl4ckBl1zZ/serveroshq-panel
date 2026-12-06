/**
 * App\Sso\SamlClient (app/Sso/SamlClient.php): SAML for a workspace's connection: the AuthnRequest
 * (redirect binding, signed when the connection signs requests), the SP metadata (with the signing
 * and encryption certificates), the SP key pairs and the rotation of the encryption pair, reading
 * the IdP's metadata, and consume(): the Response checked like php-saml's isValid() plus the schema,
 * no SHA-1, replay protection, then the profile.
 *
 * Differences from upstream: generateKeyPair() is async (an RSA key takes a while) and writes the
 * self-signed certificate itself (sha256WithRSAEncryption, CN, ten years, random serial,
 * OpenSSL's v3_ca extensions), and the clock drift is php-saml's 180 seconds, not config('sso.leeway')
 * (which upstream only gives OIDC). atUrl() pins the URL only for a synchronous check.
 */
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { HttpClientException, type PendingRequest, type Response } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { time } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceSsoConnection } from './models/WorkspaceSsoConnection';
import { SamlDecrypter } from './SamlDecrypter';
import { SamlResponse } from './SamlResponse';
import { SamlSchema } from './SamlSchema';
import {
    AuthnRequest,
    Constants,
    IdPMetadataParser,
    Metadata,
    type SamlSettingsArray,
    SelfUrl,
    Settings,
    ValidationError,
    XMLSecurityKey,
    base64DecodeStrict,
    blank,
    buildMessageSignature,
    filled,
    loadXML,
    phpEmpty,
    query,
    redirect,
    saveXML,
    type IdPMetadata,
} from './SamlToolkit';
import { SsoException } from './SsoException';
import { SsoHttp } from './SsoHttp';
import { SsoProfile } from './SsoProfile';

export interface SamlConsumeResult {
    profile: SsoProfile;
    inResponseTo: string | null;
    attributes: Record<string, string[]>;
    nameId: string;
    nameIdFormat: string | null;
    sessionIndex: string | null;
    encrypted: boolean;
}

export interface SamlIdpMetadata {
    entityId: string;
    ssoUrl: string;
    certificates: string[];
    sloUrl: string | null;
    sloResponseUrl: string | null;
}

const generateRsaKeyPair = promisify(crypto.generateKeyPair);

/** PHP's trim(): spaces, tabs, newlines, NUL and vertical tab only. */
const phpTrim = (value: string): string => value.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

// ---------------------------------------------------------------- a self-signed certificate in DER

function der(tag: number, ...contents: Buffer[]): Buffer {
    const body = Buffer.concat(contents);
    if (body.length < 0x80) return Buffer.concat([Buffer.from([tag, body.length]), body]);
    const length: number[] = [];
    for (let n = body.length; n > 0; n = Math.floor(n / 256)) length.unshift(n % 256);
    return Buffer.concat([Buffer.from([tag, 0x80 | length.length, ...length]), body]);
}

const sequence = (...contents: Buffer[]): Buffer => der(0x30, ...contents);

function oid(dotted: string): Buffer {
    const parts = dotted.split('.').map(Number);
    const bytes = [40 * parts[0] + parts[1]];
    for (const part of parts.slice(2)) {
        const encoded = [part & 0x7f];
        for (let rest = part >>> 7; rest > 0; rest >>>= 7) encoded.unshift((rest & 0x7f) | 0x80);
        bytes.push(...encoded);
    }
    return der(0x06, Buffer.from(bytes));
}

function integer(value: Buffer): Buffer {
    let start = 0;
    while (start < value.length - 1 && value[start] === 0) start++;
    const trimmed = value.subarray(start);
    return der(0x02, trimmed[0] & 0x80 ? Buffer.concat([Buffer.from([0]), trimmed]) : trimmed);
}

function x509Time(date: Date): Buffer {
    const pad = (n: number, width = 2): string => String(n).padStart(width, '0');
    const year = date.getUTCFullYear();
    const rest = `${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
    return year >= 1950 && year < 2050 ? der(0x17, Buffer.from(pad(year % 100) + rest)) : der(0x18, Buffer.from(pad(year, 4) + rest));
}

function selfSignedCertificate(commonName: string, publicKey: crypto.KeyObject, privateKey: crypto.KeyObject, days: number): string {
    const sha256WithRsa = sequence(oid('1.2.840.113549.1.1.11'), der(0x05));
    const name = sequence(der(0x31, sequence(oid('2.5.4.3'), der(0x0c, Buffer.from(commonName, 'utf8')))));
    const serial = crypto.randomBytes(8);
    serial[0] &= 0x7f;
    if (serial.every((byte) => byte === 0)) serial[7] = 1;
    const keyId = crypto.createHash('sha1').update(publicKey.export({ type: 'pkcs1', format: 'der' })).digest();
    const notBefore = new Date(time() * 1000);
    const notAfter = new Date((time() + days * 86400) * 1000);
    const extensions = der(
        0xa3,
        sequence(
            sequence(oid('2.5.29.14'), der(0x04, der(0x04, keyId))),
            sequence(oid('2.5.29.35'), der(0x04, sequence(der(0x80, keyId)))),
            sequence(oid('2.5.29.19'), der(0x01, Buffer.from([0xff])), der(0x04, sequence(der(0x01, Buffer.from([0xff]))))),
        ),
    );
    const tbs = sequence(
        der(0xa0, integer(Buffer.from([2]))),
        integer(serial),
        sha256WithRsa,
        name,
        sequence(x509Time(notBefore), x509Time(notAfter)),
        name,
        publicKey.export({ type: 'spki', format: 'der' }),
        extensions,
    );
    const signature = crypto.sign('sha256', tbs, privateKey);
    const certificate = sequence(tbs, sha256WithRsa, der(0x03, Buffer.concat([Buffer.from([0]), signature])));
    const body = certificate.toString('base64').replace(/.{1,64}/g, '$&\n');
    return `-----BEGIN CERTIFICATE-----\n${body}-----END CERTIFICATE-----\n`;
}

export class SamlClient {
    static phpClass = 'App\\Sso\\SamlClient';

    static readonly EMAIL_ATTRIBUTES: readonly string[] = [
        'email', 'mail', 'emailaddress', 'Email', 'EmailAddress',
        WorkspaceSsoConnection.ENTRA_EMAIL,
        'urn:oid:0.9.2342.19200300.100.1.3',
    ];

    static readonly GROUP_ATTRIBUTES: readonly string[] = ['groups', 'Groups', 'memberOf', WorkspaceSsoConnection.ENTRA_GROUPS];

    static readonly ENCRYPTION_KEY_BITS = 3072;

    static readonly SIGNATURE_METHODS: readonly string[] = [XMLSecurityKey.RSA_SHA256, XMLSecurityKey.RSA_SHA384, XMLSecurityKey.RSA_SHA512];

    static readonly DIGEST_METHODS: readonly string[] = [
        'http://www.w3.org/2001/04/xmlenc#sha256',
        'http://www.w3.org/2001/04/xmldsig-more#sha384',
        'http://www.w3.org/2001/04/xmlenc#sha512',
    ];

    static readonly NAME_ATTRIBUTES: readonly string[] = ['name', 'displayName', 'displayname', WorkspaceSsoConnection.ENTRA_NAME, 'urn:oid:2.16.840.1.113730.3.1.241'];

    static instance(): SamlClient {
        return app.make<SamlClient>(SamlClient.phpClass, () => new SamlClient());
    }

    /** The IdP's sign-in URL with the AuthnRequest, and the request's ID. */
    async loginUrl(connection: WorkspaceSsoConnection, relayState: string): Promise<[url: string, requestId: string]> {
        if (!SsoHttp.isBrowserSafe(connection.idp_sso_url)) {
            throw new SsoException('This connection’s sign-in URL needs to start with https://. Ask your admin to check it.');
        }
        await this.ensureKeys(connection);
        // Auth::login($relayState, [], false, false, true, false)
        const settings = new Settings(this.settings(connection));
        const request = new AuthnRequest(settings, false, false, false);
        const samlRequest = request.getRequest();
        const parameters: Record<string, string> = {
            SAMLRequest: samlRequest,
            RelayState: relayState !== '' && relayState !== '0' ? relayState : SelfUrl.routedNoQuery(),
        };
        const security = settings.getSecurityData();
        if (security.authnRequestsSigned) {
            const signature = buildMessageSignature(settings.getSPkey() ?? '', samlRequest, parameters.RelayState, security.signatureAlgorithm, 'SAMLRequest');
            parameters.SigAlg = security.signatureAlgorithm;
            parameters.Signature = signature;
        }

        return [redirect(settings.getIdPSSOUrl(), parameters), request.getId()];
    }

    async metadata(connection: WorkspaceSsoConnection): Promise<string> {
        await this.ensureKeys(connection);
        const sp = {
            entityId: connection.spEntityId(),
            assertionConsumerService: { url: connection.acsUrl(), binding: Constants.BINDING_HTTP_POST },
            singleLogoutService: { url: connection.slsUrl(), binding: Constants.BINDING_HTTP_REDIRECT },
            NameIDFormat: Constants.NAMEID_EMAIL_ADDRESS,
        };
        const xml = Metadata.builder(sp, connection.sign_requests && filled(connection.sp_certificate), connection.want_assertions_signed);

        const dom = loadXML(xml);
        const descriptor = dom === false ? undefined : query(dom, '//md:SPSSODescriptor')[0];
        if (dom === false || descriptor === undefined) {
            return xml;
        }
        const redirectSls = query(dom, '//md:SingleLogoutService')[0];
        if (redirectSls !== undefined) {
            const post = dom.createElementNS(Constants.NS_MD, 'md:SingleLogoutService');
            post.setAttribute('Binding', Constants.BINDING_HTTP_POST);
            post.setAttribute('Location', connection.slsUrl());
            redirectSls.parentNode?.insertBefore(post, redirectSls.nextSibling);
        }

        const keys: ['signing' | 'encryption', string][] = [];
        if (filled(connection.sp_certificate)) {
            keys.push(['signing', String(connection.sp_certificate)]);
        }
        for (const cert of [connection.sp_encryption_certificate, connection.sp_encryption_next_certificate]) {
            if (filled(cert)) {
                keys.push(['encryption', String(cert)]);
            }
        }
        const first = descriptor.firstChild;
        for (const [use, pem] of keys) {
            descriptor.insertBefore(this.keyDescriptor(dom, use, pem), first);
        }

        return saveXML(dom);
    }

    async ensureKeys(connection: WorkspaceSsoConnection): Promise<void> {
        if (!connection.isSaml() || !this.needsKeys(connection)) {
            return;
        }
        if (!connection.exists) {
            await this.makeKeys(connection);

            return;
        }

        // One at a time: two requests mustn't each make and publish a different key pair.
        await Cache.lock('sso:keys:' + connection.id, 30).block(15, async () => {
            const fresh = (await WorkspaceSsoConnection.query().whereKey(connection.id).first()) as WorkspaceSsoConnection | null;
            if (fresh !== null) {
                for (const key of ['sp_encryption_certificate', 'sp_encryption_private_key', 'sp_certificate', 'sp_private_key'] as const) {
                    if (blank(connection[key]) && filled(fresh[key])) {
                        connection[key] = fresh[key];
                        connection.syncOriginalAttribute(key);
                    }
                }
            }
            if (this.needsKeys(connection)) {
                await this.makeKeys(connection);
            }
        });
    }

    private needsKeys(connection: WorkspaceSsoConnection): boolean {
        return (
            blank(connection.sp_encryption_certificate) ||
            blank(connection.sp_encryption_private_key) ||
            ((connection.sign_requests || filled(connection.idp_slo_url)) && (blank(connection.sp_certificate) || blank(connection.sp_private_key)))
        );
    }

    private async makeKeys(connection: WorkspaceSsoConnection): Promise<void> {
        const label = 'ServerOS SSO ' + (await connection.related<Workspace>('workspace')).slug;
        if (blank(connection.sp_encryption_certificate) || blank(connection.sp_encryption_private_key)) {
            const pair = await SamlClient.generateKeyPair(label + ' encryption', SamlClient.ENCRYPTION_KEY_BITS);
            connection.forceFill({ sp_encryption_certificate: pair.certificate, sp_encryption_private_key: pair.key });
        }
        if ((connection.sign_requests || filled(connection.idp_slo_url)) && (blank(connection.sp_certificate) || blank(connection.sp_private_key))) {
            const pair = await SamlClient.generateKeyPair(label);
            connection.forceFill({ sp_certificate: pair.certificate, sp_private_key: pair.key });
        }
        if (connection.exists && connection.isDirty()) {
            await connection.save();
        }
    }

    async startRotation(connection: WorkspaceSsoConnection): Promise<void> {
        await this.ensureKeys(connection);
        const workspace = await connection.related<Workspace>('workspace');
        const pair = await SamlClient.generateKeyPair('ServerOS SSO ' + workspace.slug + ' encryption', SamlClient.ENCRYPTION_KEY_BITS);
        await connection.forceFill({ sp_encryption_next_certificate: pair.certificate, sp_encryption_next_private_key: pair.key }).save();
    }

    async finishRotation(connection: WorkspaceSsoConnection): Promise<void> {
        if (blank(connection.sp_encryption_next_certificate) || blank(connection.sp_encryption_next_private_key)) {
            throw new SsoException('There’s no rotation to finish.');
        }
        await connection
            .forceFill({
                sp_encryption_certificate: connection.sp_encryption_next_certificate,
                sp_encryption_private_key: connection.sp_encryption_next_private_key,
                sp_encryption_next_certificate: null,
                sp_encryption_next_private_key: null,
            })
            .save();
    }

    static decryptionKeys(connection: WorkspaceSsoConnection): string[] {
        return [String(connection.sp_encryption_private_key ?? ''), String(connection.sp_encryption_next_private_key ?? '')].filter((key) => key !== '');
    }

    private keyDescriptor(dom: Document, use: 'signing' | 'encryption', pem: string): Element {
        const descriptor = dom.createElementNS(Constants.NS_MD, 'md:KeyDescriptor');
        descriptor.setAttribute('use', use);
        const info = dom.createElementNS(Constants.NS_DS, 'ds:KeyInfo');
        const data = dom.createElementNS(Constants.NS_DS, 'ds:X509Data');
        const certificate = dom.createElementNS(Constants.NS_DS, 'ds:X509Certificate');
        certificate.appendChild(dom.createTextNode(SamlClient.normalizeCertificate(pem) ?? ''));
        data.appendChild(certificate);
        info.appendChild(data);
        descriptor.appendChild(info);
        if (use === 'encryption') {
            for (const algorithm of [XMLSecurityKey.AES256_GCM, XMLSecurityKey.AES128_GCM, XMLSecurityKey.RSA_OAEP_MGF1P, XMLSecurityKey.RSA_OAEP]) {
                const method = dom.createElementNS(Constants.NS_MD, 'md:EncryptionMethod');
                method.setAttribute('Algorithm', algorithm);
                descriptor.appendChild(method);
            }
        }

        return descriptor;
    }

    /** The SAMLResponse an IdP posted to the ACS, checked; the person it names. */
    async consume(connection: WorkspaceSsoConnection, samlResponse: string): Promise<SamlConsumeResult> {
        if (!connection.isConfigured()) {
            throw new SsoException('SSO isn’t finished setting up for this workspace.');
        }

        await this.ensureKeys(connection);
        let response: SamlResponse;
        try {
            const settings = new Settings(this.settings(connection, true));
            response = new SamlResponse(settings, samlResponse, SamlClient.decryptionKeys(connection));
        } catch (e) {
            if (e instanceof SsoException) throw e;
            throw new SsoException('The sign-in from your identity provider couldn’t be read.', e instanceof Error ? e.message : String(e));
        }
        if (!SamlClient.validSchema(response.document)) {
            throw new SsoException('The sign-in from your identity provider didn’t check out. Try again, or ask your admin to check the connection.', 'The response doesn’t match the SAML protocol schema.');
        }
        if (response.wasEncrypted() && !SamlClient.validSchema(response.decryptedDocument as Document)) {
            throw SamlDecrypter.failed();
        }
        // php-saml accepts SHA-1 signatures and digests; we don't.
        for (const document of [response.document, response.wasEncrypted() ? response.decryptedDocument : null]) {
            if (document === null) continue;
            const weak = SamlClient.weakSignatureAlgorithm(document);
            if (weak !== null) {
                throw new SsoException(
                    'Your identity provider signs the sign-in with an algorithm ServerOS doesn’t accept. Set it to sign with RSA-SHA256 and a SHA-256 digest.',
                    'Signature or digest algorithm ' + weak + ' isn’t accepted.',
                );
            }
        }

        const valid = this.atUrl(connection.acsUrl(), () => response.isValid());
        if (!valid) {
            const error = response.getErrorException();
            if (error instanceof ValidationError && error.code === ValidationError.NO_ENCRYPTED_ASSERTION) {
                throw new SsoException(
                    'Your identity provider sent the sign-in unencrypted, and this connection requires encrypted assertions. Turn on assertion encryption there with ServerOS’s encryption certificate, or ask your admin.',
                    'The assertion isn’t encrypted and Require encrypted assertions is on.',
                );
            }

            throw new SsoException('The sign-in from your identity provider didn’t check out. Try again, or ask your admin to check the connection.', response.getError());
        }

        const assertionId = response.getAssertionId() ?? '';
        const expires = response.getAssertionNotOnOrAfter() || time() + 300;
        const ttl = Math.max(60, expires - time() + Constants.ALLOWED_CLOCK_DRIFT);
        if (assertionId === '' || !(await Cache.add('sso:saml:seen:' + connection.id + ':' + crypto.createHash('sha256').update(assertionId).digest('hex'), true, ttl))) {
            throw new SsoException('That sign-in has already been used. Start again.', 'Assertion ' + assertionId + ' was seen before.');
        }

        let attributes: Record<string, string[]>;
        try {
            attributes = this.attributes(response);
        } catch (e) {
            throw new SsoException('The sign-in from your identity provider couldn’t be read.', e instanceof Error ? e.message : String(e));
        }

        return {
            profile: this.toProfile(connection, response, attributes),
            inResponseTo: this.inResponseTo(response),
            attributes,
            nameId: response.getNameId() ?? '',
            nameIdFormat: response.getNameIdFormat() || null,
            sessionIndex: response.getSessionIndex() || null,
            encrypted: response.wasEncrypted(),
        };
    }

    /** What the IdP's metadata says: entity ID, sign-in URL, signing certificates, logout URLs. */
    parseMetadata(xml: string): SamlIdpMetadata {
        let info: IdPMetadata;
        try {
            info = IdPMetadataParser.parseXML(xml);
        } catch (e) {
            throw new SsoException('That metadata couldn’t be read.', e instanceof Error ? e.message : String(e));
        }
        const idp = info.idp ?? {};
        const listed = idp.x509certMulti?.signing ?? (idp.x509cert !== undefined ? [idp.x509cert] : []);
        const entityId = idp.entityId;
        const ssoUrl = idp.singleSignOnService?.url;

        if (typeof entityId !== 'string' || entityId === '' || typeof ssoUrl !== 'string' || ssoUrl === '') {
            throw new SsoException('That metadata doesn’t describe an identity provider (no entity ID or sign-in URL).');
        }
        const certificates = listed.map((cert) => SamlClient.normalizeCertificate(cert)).filter((cert): cert is string => cert !== null);
        if (certificates.length === 0) {
            throw new SsoException('That metadata has no signing certificate.');
        }

        const slo = idp.singleLogoutService;
        const sloUrl = typeof slo?.url === 'string' && slo.url !== '' ? slo.url : null;
        const sloResponseUrl = typeof slo?.responseUrl === 'string' && slo.responseUrl !== '' && slo.responseUrl !== sloUrl ? slo.responseUrl : null;

        // Browsers are sent to all three, so nothing but a web address gets in, on save or on the daily refresh.
        if (!SsoHttp.isBrowserSafe(ssoUrl)) {
            throw new SsoException('The sign-in URL in that metadata needs to start with https://.');
        }
        for (const logout of [sloUrl, sloResponseUrl]) {
            if (logout !== null && !SsoHttp.isBrowserSafe(logout)) {
                throw new SsoException('The logout URL in that metadata needs to start with https://.');
            }
        }

        return { entityId, ssoUrl, certificates, sloUrl, sloResponseUrl };
    }

    async fetchMetadata(url: string): Promise<string> {
        let response: Response;
        try {
            response = await SsoHttp.get(url, (request: PendingRequest) => request.accept('application/xml, text/xml, */*'));
        } catch (e) {
            if (e instanceof HttpClientException) {
                throw new SsoException('We couldn’t fetch the metadata from that address.', e.message);
            }
            throw e;
        }
        if (!response.successful() || response.body().trim() === '') {
            throw new SsoException('We couldn’t fetch the metadata from that address.', 'It answered ' + response.status() + '.');
        }

        return response.body();
    }

    // php-saml's XML Encryption schema predates 1.1: Keycloak's xenc11 parameters are left out of the copy checked.
    static validSchema(document: Document): boolean {
        return SamlSchema.validate(document, (element) => {
            const parent = element.parentNode;
            return (
                (element.namespaceURI ?? null) === Constants.NS_XENC11 &&
                parent !== null &&
                parent.nodeType === 1 &&
                ((parent as Element).namespaceURI ?? null) === Constants.NS_XENC &&
                (parent as Element).localName === 'EncryptionMethod'
            );
        });
    }

    static weakSignatureAlgorithm(document: Document): string | null {
        const checks: [string, readonly string[]][] = [
            ['//ds:Signature/ds:SignedInfo/ds:SignatureMethod', SamlClient.SIGNATURE_METHODS],
            ['//ds:Signature/ds:SignedInfo/ds:Reference/ds:DigestMethod', SamlClient.DIGEST_METHODS],
        ];
        for (const [path, allowed] of checks) {
            for (const node of query(document, path)) {
                const algorithm = node.getAttribute('Algorithm') ?? '';
                if (!allowed.includes(algorithm)) {
                    return algorithm !== '' ? algorithm : 'missing';
                }
            }
        }

        return null;
    }

    /** The certificate's base64 body (no armour, no whitespace), or null when it isn't an X.509 certificate. */
    static normalizeCertificate(cert: string): string | null {
        const body = cert.replace(/-----(BEGIN|END) CERTIFICATE-----|[ \t\n\x0B\f\r]+/g, '');
        const der = body === '' ? null : base64DecodeStrict(body);
        if (der === null) {
            return null;
        }
        try {
            new crypto.X509Certificate(der);
        } catch {
            return null;
        }

        return body;
    }

    /** A new RSA key (PKCS#8 PEM) and a self-signed certificate for it (PEM), valid for ten years. */
    static async generateKeyPair(commonName: string, bits = 2048): Promise<{ certificate: string; key: string }> {
        try {
            const { publicKey, privateKey } = await generateRsaKeyPair('rsa', { modulusLength: bits });
            const certificate = selfSignedCertificate(Array.from(commonName).slice(0, 64).join(''), publicKey, privateKey, 3650);
            const key = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
            return { certificate, key };
        } catch {
            throw new SsoException('We couldn’t make a signing key. Try again?');
        }
    }

    settings(connection: WorkspaceSsoConnection, decrypting = false): SamlSettingsArray {
        const hasSigningKey = filled(connection.sp_certificate) && filled(connection.sp_private_key);
        const sign = connection.sign_requests && hasSigningKey;
        const useEncryptionPair = decrypting && filled(connection.sp_encryption_certificate) && filled(connection.sp_encryption_private_key);
        const spCert = useEncryptionPair ? String(connection.sp_encryption_certificate) : hasSigningKey ? String(connection.sp_certificate) : '';
        const spKey = useEncryptionPair ? String(connection.sp_encryption_private_key) : hasSigningKey ? String(connection.sp_private_key) : '';

        return {
            strict: true,
            debug: false,
            sp: {
                entityId: connection.spEntityId(),
                assertionConsumerService: {
                    url: connection.acsUrl(),
                    binding: Constants.BINDING_HTTP_POST,
                },
                singleLogoutService: {
                    url: connection.slsUrl(),
                    binding: Constants.BINDING_HTTP_REDIRECT,
                },
                NameIDFormat: Constants.NAMEID_EMAIL_ADDRESS,
                x509cert: spCert,
                privateKey: spKey,
            },
            idp: {
                entityId: String(connection.idp_entity_id ?? ''),
                singleSignOnService: {
                    url: String(connection.idp_sso_url ?? ''),
                    binding: Constants.BINDING_HTTP_REDIRECT,
                },
                x509certMulti: { signing: connection.idp_certificates ?? [] },
                ...(filled(connection.idp_slo_url)
                    ? {
                          singleLogoutService: {
                              url: String(connection.idp_slo_url),
                              responseUrl: String(phpEmpty(connection.idp_slo_response_url) ? connection.idp_slo_url : connection.idp_slo_response_url),
                              binding: Constants.BINDING_HTTP_REDIRECT,
                          },
                      }
                    : {}),
            },
            security: {
                authnRequestsSigned: sign,
                logoutRequestSigned: hasSigningKey && !decrypting,
                logoutResponseSigned: hasSigningKey && !decrypting,
                wantAssertionsEncrypted: connection.require_encrypted_assertions && useEncryptionPair,
                wantAssertionsSigned: connection.want_assertions_signed,
                // Without signed assertions, the whole response must be signed.
                wantMessagesSigned: !connection.want_assertions_signed,
                wantNameId: true,
                wantXMLValidation: !decrypting,
                requestedAuthnContext: false,
                destinationStrictlyMatches: true,
                relaxDestinationValidation: false,
                rejectUnsolicitedResponsesWithInResponseTo: false,
                allowRepeatAttributeName: true,
                signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
                digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
            },
        };
    }

    private toProfile(connection: WorkspaceSsoConnection, response: SamlResponse, attributes: Record<string, string[]>): SsoProfile {
        const nameId = phpTrim(response.getNameId() ?? '');
        const format = response.getNameIdFormat() ?? '';
        if (nameId === '') {
            throw new SsoException('Your identity provider didn’t say who signed in.', 'The assertion has no NameID.');
        }
        if (format === Constants.NAMEID_TRANSIENT) {
            throw new SsoException('Your identity provider sends a different ID each time. Set its NameID format to email or persistent.', 'NameID format is transient.');
        }

        const has = (name: string): boolean => Object.hasOwn(attributes, name);

        let email: string | null = null;
        for (const name of [connection.email_attribute, ...SamlClient.EMAIL_ATTRIBUTES].filter((value): value is string => typeof value === 'string' && value !== '' && value !== '0')) {
            if (has(name) && (email = SsoProfile.normalizeEmail(attributes[name])) !== null) {
                break;
            }
        }
        email ??= SsoProfile.normalizeEmail(nameId);
        if (email === null) {
            throw new SsoException('Your identity provider didn’t send an email address. Send it as the NameID or an email attribute.');
        }

        const groupNames = [...new Set([connection.group_attribute, ...SamlClient.GROUP_ATTRIBUTES])];
        let groups: string[] = [];
        for (const name of groupNames) {
            if (has(name)) {
                groups = SsoProfile.groupsFrom(attributes[name]);
                break;
            }
        }

        let name: string | null = null;
        for (const attribute of [connection.name_attribute, ...SamlClient.NAME_ATTRIBUTES].filter((value): value is string => typeof value === 'string' && value !== '' && value !== '0')) {
            const first = has(attribute) ? attributes[attribute][0] : undefined;
            if (first !== undefined && phpTrim(first) !== '') {
                name = phpTrim(first);
                break;
            }
        }
        if (name === null) {
            const pick = (...names: string[]): string => {
                for (const candidate of names) {
                    const value = has(candidate) ? attributes[candidate][0] : undefined;
                    if (value !== undefined) return value;
                }
                return '';
            };
            const first = pick('firstName', 'givenName', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname');
            const last = pick('lastName', 'sn', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname');
            const joined = phpTrim(`${first} ${last}`);
            name = phpEmpty(joined) ? null : joined;
        }

        return new SsoProfile(nameId, email, name, groups);
    }

    private attributes(response: SamlResponse): Record<string, string[]> {
        const out: Record<string, string[]> = Object.create(null) as Record<string, string[]>;
        for (const set of [response.getAttributes(), response.getAttributesWithFriendlyName()]) {
            for (const [name, values] of Object.entries(set)) {
                if (!Object.hasOwn(out, name)) {
                    out[name] = [...values];
                }
            }
        }

        return out;
    }

    private inResponseTo(response: SamlResponse): string | null {
        const root = response.document.documentElement;
        if (root.hasAttribute('InResponseTo')) {
            return root.getAttribute('InResponseTo') || null;
        }
        const document = response.wasEncrypted() ? (response.decryptedDocument as Document) : response.document;
        const node = query(document, '//saml:SubjectConfirmationData[@InResponseTo]')[0];

        return node !== undefined ? node.getAttribute('InResponseTo') || null : null;
    }

    /**
     * php-saml reads the URL from $_SERVER: pin it to our ACS URL, whatever proxy is in front. Only
     * for a synchronous check (the URL is back to what it was as soon as $check returns).
     */
    atUrl<T>(url: string, check: () => T): T {
        const previous = SelfUrl.pin(url);
        try {
            return check();
        } finally {
            SelfUrl.restore(previous);
        }
    }
}
