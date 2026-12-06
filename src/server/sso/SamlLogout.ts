/**
 * App\Sso\SamlLogout (app/Sso/SamlLogout.php): SAML single logout. requestUrl() is the LogoutRequest
 * we send the IdP when someone signs out of ServerOS; receive() checks a LogoutRequest or
 * LogoutResponse from the IdP (either binding: signed query or signed XML), and answer() is our
 * LogoutResponse to the IdP's request, on the binding it came in on.
 *
 * The query string signed is read from the request's URL (WHATWG-parsed, so characters a URL can't
 * hold arrive percent-encoded; the IdP encodes the values it signs anyway).
 */
import crypto from 'node:crypto';
import type { Request } from '@/server/http/Request';
import { Cache } from '@/server/laravel/cache';
import { time } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { parseUrl } from '@/server/support/Integrations/php';
import type { TrackedSsoSession } from './models/TrackedSsoSession';
import type { WorkspaceSsoConnection } from './models/WorkspaceSsoConnection';
import { SamlClient } from './SamlClient';
import { SamlDecrypter } from './SamlDecrypter';
import {
    Constants,
    LogoutRequest,
    LogoutResponse,
    SamlError,
    SelfUrl,
    Settings,
    XMLSecurityKey,
    base64DecodeStrict,
    blank,
    buildMessageSignature,
    addSign,
    escapeHtml,
    filled,
    formatCert,
    gzinflate,
    loadXML,
    parseSAML2Time,
    phpEmpty,
    query,
    redirect,
    urldecode,
    validateSign,
} from './SamlToolkit';
import { SsoException } from './SsoException';
import { SsoHttp } from './SsoHttp';

export type SamlLogoutMessage =
    | { kind: 'request'; id: string; nameId: string; sessionIndexes: string[]; relayState: string | null; binding: 'redirect' | 'post' }
    | { kind: 'response'; inResponseTo: string | null; success: boolean; relayState: string | null };

type Fields = Partial<Record<string, { raw: string; value: string }>>;

/** PHP's trim(). */
const phpTrim = (value: string): string => value.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

/** json_encode() of a string or null: slashes and non-ASCII escaped, as PHP does by default. */
function jsonEncode(value: string | null): string {
    if (value === null) return 'null';
    return JSON.stringify(value).replace(/[/\u007f-￿]/g, (ch) => (ch === '/' ? '\\/' : '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')));
}

export class SamlLogout {
    static phpClass = 'App\\Sso\\SamlLogout';

    private static readonly SIGNATURE_ALGORITHMS: Readonly<Record<string, string>> = {
        [XMLSecurityKey.RSA_SHA256]: 'sha256',
        [XMLSecurityKey.RSA_SHA384]: 'sha384',
        [XMLSecurityKey.RSA_SHA512]: 'sha512',
    };

    private static readonly FIELDS: readonly string[] = ['SAMLRequest', 'SAMLResponse', 'RelayState', 'SigAlg', 'Signature'];

    private static readonly MAX_AGE_SECONDS = 300;

    constructor(private readonly saml: SamlClient = SamlClient.instance()) {}

    static instance(): SamlLogout {
        return app.make<SamlLogout>(SamlLogout.phpClass, () => new SamlLogout());
    }

    /** The IdP's logout URL with our LogoutRequest for the session, and the request's ID; null when there's nothing to send. */
    async requestUrl(connection: WorkspaceSsoConnection, session: TrackedSsoSession, relayState: string): Promise<{ url: string; id: string } | null> {
        if (!SsoHttp.isBrowserSafe(connection.idp_slo_url) || blank(session.saml_name_id) || !connection.isConfigured()) {
            return null;
        }
        await this.saml.ensureKeys(connection);
        // Auth::logout($relayState, [], $nameId, $sessionIndex, true, $nameIdFormat)
        const settings = new Settings(this.saml.settings(connection));
        const sloUrl = settings.getIdPSLOUrl();
        if (phpEmpty(sloUrl)) {
            throw new SamlError('The IdP does not support Single Log Out', SamlError.SAML_SINGLE_LOGOUT_NOT_SUPPORTED);
        }
        const request = new LogoutRequest(settings, String(session.saml_name_id), session.saml_session_index, session.saml_name_id_format);
        const samlRequest = request.getRequest();
        const parameters: Record<string, string> = {
            SAMLRequest: samlRequest,
            RelayState: !phpEmpty(relayState) ? relayState : SelfUrl.routedNoQuery(),
        };
        const security = settings.getSecurityData();
        if (security.logoutRequestSigned) {
            parameters.SigAlg = security.signatureAlgorithm;
            parameters.Signature = buildMessageSignature(settings.getSPkey() ?? '', samlRequest, parameters.RelayState, security.signatureAlgorithm, 'SAMLRequest');
        }

        return { url: redirect(String(sloUrl), parameters), id: request.id };
    }

    async receive(connection: WorkspaceSsoConnection, request: Request): Promise<SamlLogoutMessage> {
        const post = request.isMethod('POST');
        // Redirect: only values from the one signed query parse. POST: the body only, never the query.
        const fields = post ? this.postFields(request) : this.queryFields(request);
        const field = fields.SAMLRequest !== undefined ? 'SAMLRequest' : fields.SAMLResponse !== undefined ? 'SAMLResponse' : null;
        if (fields.SAMLRequest !== undefined && fields.SAMLResponse !== undefined) {
            throw new SsoException('This address takes SAML logout messages from an identity provider.', 'Both SAMLRequest and SAMLResponse were sent.');
        }
        const raw = field !== null ? fields[field]?.value : undefined;
        if (field === null || raw === undefined || raw === '' || !connection.isConfigured()) {
            throw new SsoException('This address takes SAML logout messages from an identity provider.');
        }
        const relay = fields.RelayState?.value ?? null;

        const decoded = base64DecodeStrict(raw);
        const xml = decoded === null ? false : post ? decoded.toString('utf8') : gzinflate(decoded);
        if (xml === false || xml === '') {
            throw new SsoException('The logout message couldn’t be read.');
        }
        const dom = loadXML(xml);
        if (dom === false || dom.documentElement === null) {
            throw new SsoException('The logout message couldn’t be read.');
        }
        if (!SamlClient.validSchema(dom)) {
            throw new SsoException('The logout message isn’t valid SAML.');
        }
        const root = dom.documentElement;
        const expected = field === 'SAMLRequest' ? 'LogoutRequest' : 'LogoutResponse';
        if ((root.namespaceURI ?? null) !== Constants.NS_SAMLP || root.localName !== expected) {
            throw new SsoException('That isn’t a logout message.');
        }

        this.checkCommon(connection, root);
        const signed = post ? this.checkXmlSignature(connection, xml, dom, root) : this.checkQuerySignature(connection, fields, field);

        if (expected === 'LogoutResponse') {
            if (signed === false) {
                throw new SsoException('The logout response from your identity provider didn’t check out.');
            }
            const status = query(dom, '/samlp:LogoutResponse/samlp:Status/samlp:StatusCode')[0];

            return {
                kind: 'response',
                inResponseTo: phpEmpty(root.getAttribute('InResponseTo')) ? null : root.getAttribute('InResponseTo'),
                success: status !== undefined && status.getAttribute('Value') === Constants.STATUS_SUCCESS,
                relayState: relay,
            };
        }

        if (signed !== true) {
            throw new SsoException('The logout request from your identity provider isn’t signed.', 'Unsigned LogoutRequest.');
        }
        const id = root.getAttribute('ID') ?? '';
        if (
            id === '' ||
            !(await Cache.add(
                'sso:saml:logout:' + connection.id + ':' + crypto.createHash('sha256').update(id).digest('hex'),
                true,
                SamlLogout.MAX_AGE_SECONDS * 2 + Constants.ALLOWED_CLOCK_DRIFT,
            ))
        ) {
            throw new SsoException('That logout request was used already.');
        }
        if (root.hasAttribute('NotOnOrAfter')) {
            const notOnOrAfter = parseSAML2Time(root.getAttribute('NotOnOrAfter'));
            if (notOnOrAfter === null || notOnOrAfter <= time() - Constants.ALLOWED_CLOCK_DRIFT) {
                throw new SsoException('That logout request has expired.');
            }
        }

        return {
            kind: 'request',
            id,
            nameId: this.nameId(connection, dom),
            sessionIndexes: this.sessionIndexes(dom),
            relayState: relay,
            binding: post ? 'post' : 'redirect',
        };
    }

    /** Our LogoutResponse to the IdP's request: a redirect, or a self-submitting form for the POST binding; null without an IdP logout URL. */
    async answer(connection: WorkspaceSsoConnection, inResponseTo: string, relayState: string | null, binding: string): Promise<{ redirect: string } | { html: string; nonce: string; origin: string } | null> {
        const destination = String((phpEmpty(connection.idp_slo_response_url) ? connection.idp_slo_url : connection.idp_slo_response_url) ?? '');
        // The browser is sent there, by redirect or by a form: a web address or nothing.
        if (blank(connection.idp_slo_url) || !SsoHttp.isBrowserSafe(connection.idp_slo_url) || !SsoHttp.isBrowserSafe(destination)) {
            return null;
        }
        await this.saml.ensureKeys(connection);
        const settings = new Settings(this.saml.settings(connection));
        const hasKey = filled(connection.sp_private_key) && filled(connection.sp_certificate);

        const response = new LogoutResponse(settings);
        response.build(inResponseTo);

        if (binding === 'post') {
            let xml = response.getXML();
            if (hasKey) {
                xml = addSign(xml, String(connection.sp_private_key), String(connection.sp_certificate), XMLSecurityKey.RSA_SHA256);
            }
            const fields =
                '<input type="hidden" name="SAMLResponse" value="' +
                escapeHtml(Buffer.from(xml, 'utf8').toString('base64')) +
                '">' +
                (relayState !== null ? '<input type="hidden" name="RelayState" value="' + escapeHtml(relayState) + '">' : '');

            const nonce = Str.random(32);
            const parts = parseUrl(destination) ?? {};

            return {
                html:
                    '<!doctype html><html><head><meta charset="utf-8"><title>Signing out</title></head>' +
                    '<body><form method="post" action="' +
                    escapeHtml(destination) +
                    '">' +
                    fields +
                    '<noscript><p>Signed out of ServerOS.</p><button type="submit">Continue</button></noscript></form>' +
                    '<script nonce="' +
                    nonce +
                    '">document.forms[0].submit()</script></body></html>',
                nonce,
                origin: ((parts.scheme ?? 'https') + '://' + (parts.host ?? '')).toLowerCase() + (parts.port !== undefined ? ':' + parts.port : ''),
            };
        }

        const deflated = response.getResponse(true);
        const parameters: Record<string, string> = { SAMLResponse: deflated };
        if (relayState !== null) {
            parameters.RelayState = relayState;
        }
        if (hasKey) {
            parameters.SigAlg = XMLSecurityKey.RSA_SHA256;
            parameters.Signature = buildMessageSignature(settings.getSPkey() ?? '', deflated, relayState, XMLSecurityKey.RSA_SHA256, 'SAMLResponse');
        }

        return { redirect: redirect(destination, parameters) };
    }

    private checkCommon(connection: WorkspaceSsoConnection, root: Element): void {
        let issuer: string | null = null;
        for (let child = root.firstChild; child !== null; child = child.nextSibling) {
            if (child.nodeType === 1 && (child as Element).localName === 'Issuer' && ((child as Element).namespaceURI ?? null) === Constants.NS_SAML) {
                issuer = phpTrim(child.textContent ?? '');
                break;
            }
        }
        if (issuer !== (connection.idp_entity_id ?? null)) {
            throw new SsoException('The logout message came from a different identity provider.', 'Issuer ' + jsonEncode(issuer) + '.');
        }
        const destination = root.getAttribute('Destination') ?? '';
        if (destination !== '' && destination !== connection.slsUrl()) {
            throw new SsoException('The logout message was meant for somewhere else.', 'Destination ' + destination + '.');
        }
        const instant = root.getAttribute('IssueInstant') ?? '';
        let at: number | null;
        try {
            at = instant !== '' ? parseSAML2Time(instant) : null;
        } catch {
            at = null;
        }
        if (at === null || Math.abs(time() - at) > SamlLogout.MAX_AGE_SECONDS + Constants.ALLOWED_CLOCK_DRIFT) {
            throw new SsoException('The logout message is too old, or from the future.');
        }
    }

    // Duplicate names (even once decoded) are refused, so the value checked is the value used.
    private queryFields(request: Request): Fields {
        const search = request.url.search;
        const queryString = search.startsWith('?') ? search.slice(1) : search;
        const out: Fields = {};
        for (const pair of queryString.split('&')) {
            if (pair === '') {
                continue;
            }
            const at = pair.indexOf('=');
            const name = at === -1 ? pair : pair.slice(0, at);
            const value = at === -1 ? '' : pair.slice(at + 1);
            let base = urldecode(name);
            const bracket = base.indexOf('[');
            if (bracket !== -1) {
                base = base.slice(0, bracket);
            }
            if (!SamlLogout.FIELDS.includes(base)) {
                continue;
            }
            if (name !== base || out[base] !== undefined) {
                throw new SsoException('The logout message couldn’t be read.', `${base} appears more than once, or under another spelling.`);
            }
            out[base] = { raw: value, value: urldecode(value) };
        }

        return out;
    }

    private postFields(request: Request): Fields {
        const out: Fields = {};
        for (const field of SamlLogout.FIELDS) {
            const value: unknown = Object.hasOwn(request.request, field) ? request.request[field] : null;
            if (value === null || value === undefined) {
                continue;
            }
            if (typeof value !== 'string') {
                throw new SsoException('The logout message couldn’t be read.', `${field} appears more than once.`);
            }
            out[field] = { raw: value, value };
        }

        return out;
    }

    private checkQuerySignature(connection: WorkspaceSsoConnection, fields: Fields, field: string): boolean | null {
        const signatureField = fields.Signature;
        if (signatureField === undefined) {
            return null;
        }
        const algorithm = fields.SigAlg?.value ?? '';
        const hash = Object.hasOwn(SamlLogout.SIGNATURE_ALGORITHMS, algorithm) ? SamlLogout.SIGNATURE_ALGORITHMS[algorithm] : undefined;
        if (hash === undefined) {
            throw new SsoException('The logout message is signed in a way ServerOS doesn’t accept. Use RSA-SHA256.', 'SigAlg ' + algorithm + '.');
        }
        let signed = field + '=' + (fields[field]?.raw ?? '');
        if (fields.RelayState !== undefined) {
            signed += '&RelayState=' + fields.RelayState.raw;
        }
        signed += '&SigAlg=' + (fields.SigAlg?.raw ?? '');
        const signature = base64DecodeStrict(signatureField.value);
        if (signature === null) {
            return false;
        }
        for (const cert of connection.idp_certificates ?? []) {
            try {
                const key = new crypto.X509Certificate(formatCert(cert)).publicKey;
                if (crypto.verify(hash, Buffer.from(signed, 'utf8'), key, signature)) {
                    return true;
                }
            } catch {
                // openssl_pkey_get_public() === false, or openssl_verify() !== 1: the next certificate.
            }
        }

        return false;
    }

    private checkXmlSignature(connection: WorkspaceSsoConnection, xml: string, dom: Document, root: Element): boolean | null {
        const signatures = query(root, './ds:Signature');
        if (signatures.length === 0) {
            return null;
        }
        const references = query(root, './ds:Signature/ds:SignedInfo/ds:Reference');
        if (signatures.length !== 1 || references.length !== 1 || references[0].getAttribute('URI') !== '#' + (root.getAttribute('ID') ?? '')) {
            return false;
        }
        const weak = SamlClient.weakSignatureAlgorithm(dom);
        if (weak !== null) {
            throw new SsoException('The logout message is signed in a way ServerOS doesn’t accept. Use RSA-SHA256.', 'Signature or digest algorithm ' + weak + '.');
        }
        try {
            return validateSign(xml, '/samlp:' + root.localName + '/ds:Signature', (connection.idp_certificates ?? []).map((cert) => formatCert(cert)));
        } catch {
            return false;
        }
    }

    private sessionIndexes(dom: Document): string[] {
        const out: string[] = [];
        for (const node of query(dom, '/samlp:LogoutRequest/samlp:SessionIndex')) {
            const value = phpTrim(node.textContent ?? '');
            if (value !== '') {
                out.push(value);
            }
        }

        return out;
    }

    private nameId(connection: WorkspaceSsoConnection, dom: Document): string {
        const plain = query(dom, '/samlp:LogoutRequest/saml:NameID')[0];
        if (plain !== undefined) {
            return phpTrim(plain.textContent ?? '');
        }
        const encrypted = query(dom, '/samlp:LogoutRequest/saml:EncryptedID/xenc:EncryptedData')[0];
        if (encrypted !== undefined) {
            return phpTrim(SamlDecrypter.decrypt(encrypted, SamlClient.decryptionKeys(connection)).textContent ?? '');
        }

        throw new SsoException('The logout request doesn’t say who to sign out.');
    }
}
