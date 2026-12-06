/**
 * The parts of onelogin/php-saml 4.3 and robrichards/xmlseclibs 3.1 that app/Sso's SAML classes
 * use (vendor/onelogin/php-saml/src/Saml2/{Constants,Utils,Settings,AuthnRequest,LogoutRequest,
 * LogoutResponse,Metadata,IdPMetadataParser,Error,ValidationError}.php and
 * vendor/robrichards/xmlseclibs/src/{XMLSecurityKey,XMLSecurityDSig}.php), on @xmldom/xmldom,
 * xpath and xml-crypto. Names, messages and templates are php-saml's.
 *
 * Where this differs from php-saml / xmlseclibs:
 * - loadXML() refuses what libxml only warns about: any parse warning, an unbound prefix.
 * - validateSign() runs xml-crypto. It takes the RSA SHA-1/256/384/512 signature methods, the
 *   SHA-1/256/384/512 digests, and only the enveloped-signature and (exclusive) c14n transforms
 *   (xmlseclibs also runs XPath filters). xml-crypto refuses a document in which two elements carry
 *   the reference's ID, and a reference must point at the Signature's parent (or be ""). xmlseclibs
 *   drops the signature node before digesting whatever the transforms say; xml-crypto honours them,
 *   so a signature without the enveloped transform doesn't verify.
 * - Values written into generated XML (Destination, SessionIndex, InResponseTo) are escaped;
 *   php-saml writes some of them raw.
 * - filterValidateUrl() is an approximation of FILTER_VALIDATE_URL: printable ASCII, a scheme, and
 *   for http(s) a valid host name.
 * - htmlentities() escapes the five HTML specials; non-ASCII stays as it is.
 * - gzinflate() stops at 1 MiB.
 * - The "current URL" (Utils::getSelfRoutedURLNoQuery) is whatever SelfUrl.pin() set:
 *   SamlClient::atUrl pins it around the synchronous isValid().
 */
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { DOMImplementation, DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { SignedXml, type HashAlgorithm, type SignatureAlgorithm, type SignedXmlOptions } from 'xml-crypto';
import * as xpath from 'xpath';
import { time } from '@/server/laravel/clock';

export const Constants = {
    NS_SAML: 'urn:oasis:names:tc:SAML:2.0:assertion',
    NS_SAMLP: 'urn:oasis:names:tc:SAML:2.0:protocol',
    NS_MD: 'urn:oasis:names:tc:SAML:2.0:metadata',
    NS_DS: 'http://www.w3.org/2000/09/xmldsig#',
    NS_XENC: 'http://www.w3.org/2001/04/xmlenc#',
    NS_XS: 'http://www.w3.org/2001/XMLSchema',
    NS_XSI: 'http://www.w3.org/2001/XMLSchema-instance',
    NS_XENC11: 'http://www.w3.org/2009/xmlenc11#',
    NS_XMLNS: 'http://www.w3.org/2000/xmlns/',
    BINDING_HTTP_POST: 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST',
    BINDING_HTTP_REDIRECT: 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect',
    NAMEID_EMAIL_ADDRESS: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
    NAMEID_UNSPECIFIED: 'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified',
    NAMEID_TRANSIENT: 'urn:oasis:names:tc:SAML:2.0:nameid-format:transient',
    NAMEID_PERSISTENT: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
    NAMEID_ENTITY: 'urn:oasis:names:tc:SAML:2.0:nameid-format:entity',
    NAMEID_ENCRYPTED: 'urn:oasis:names:tc:SAML:2.0:nameid-format:encrypted',
    CM_BEARER: 'urn:oasis:names:tc:SAML:2.0:cm:bearer',
    STATUS_SUCCESS: 'urn:oasis:names:tc:SAML:2.0:status:Success',
    ALLOWED_CLOCK_DRIFT: 180,
} as const;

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

export const XMLSecurityDSig = {
    SHA1: 'http://www.w3.org/2000/09/xmldsig#sha1',
    SHA256: 'http://www.w3.org/2001/04/xmlenc#sha256',
    SHA384: 'http://www.w3.org/2001/04/xmldsig-more#sha384',
    SHA512: 'http://www.w3.org/2001/04/xmlenc#sha512',
    C14N: 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315',
    C14N_COMMENTS: 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315#WithComments',
    EXC_C14N: 'http://www.w3.org/2001/10/xml-exc-c14n#',
    EXC_C14N_COMMENTS: 'http://www.w3.org/2001/10/xml-exc-c14n#WithComments',
    ENVELOPED: 'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
} as const;

/** Utils::RESPONSE_SIGNATURE_XPATH / ASSERTION_SIGNATURE_XPATH. */
export const RESPONSE_SIGNATURE_XPATH = '/samlp:Response/ds:Signature';
export const ASSERTION_SIGNATURE_XPATH = '/samlp:Response/saml:Assertion/ds:Signature';

/** OneLogin\Saml2\ValidationError. */
export class ValidationError extends Error {
    static readonly UNSUPPORTED_SAML_VERSION = 0;
    static readonly MISSING_ID = 1;
    static readonly WRONG_NUMBER_OF_ASSERTIONS = 2;
    static readonly MISSING_STATUS = 3;
    static readonly MISSING_STATUS_CODE = 4;
    static readonly STATUS_CODE_IS_NOT_SUCCESS = 5;
    static readonly WRONG_SIGNED_ELEMENT = 6;
    static readonly ID_NOT_FOUND_IN_SIGNED_ELEMENT = 7;
    static readonly DUPLICATED_ID_IN_SIGNED_ELEMENTS = 8;
    static readonly INVALID_SIGNED_ELEMENT = 9;
    static readonly DUPLICATED_REFERENCE_IN_SIGNED_ELEMENTS = 10;
    static readonly UNEXPECTED_SIGNED_ELEMENTS = 11;
    static readonly WRONG_NUMBER_OF_SIGNATURES_IN_RESPONSE = 12;
    static readonly WRONG_NUMBER_OF_SIGNATURES_IN_ASSERTION = 13;
    static readonly INVALID_XML_FORMAT = 14;
    static readonly WRONG_INRESPONSETO = 15;
    static readonly NO_ENCRYPTED_ASSERTION = 16;
    static readonly NO_ENCRYPTED_NAMEID = 17;
    static readonly MISSING_CONDITIONS = 18;
    static readonly ASSERTION_TOO_EARLY = 19;
    static readonly ASSERTION_EXPIRED = 20;
    static readonly WRONG_NUMBER_OF_AUTHSTATEMENTS = 21;
    static readonly NO_ATTRIBUTESTATEMENT = 22;
    static readonly ENCRYPTED_ATTRIBUTES = 23;
    static readonly WRONG_DESTINATION = 24;
    static readonly EMPTY_DESTINATION = 25;
    static readonly WRONG_AUDIENCE = 26;
    static readonly ISSUER_MULTIPLE_IN_RESPONSE = 27;
    static readonly ISSUER_NOT_FOUND_IN_ASSERTION = 28;
    static readonly WRONG_ISSUER = 29;
    static readonly SESSION_EXPIRED = 30;
    static readonly WRONG_SUBJECTCONFIRMATION = 31;
    static readonly NO_SIGNED_MESSAGE = 32;
    static readonly NO_SIGNED_ASSERTION = 33;
    static readonly NO_SIGNATURE_FOUND = 34;
    static readonly NO_NAMEID = 38;
    static readonly EMPTY_NAMEID = 39;
    static readonly SP_NAME_QUALIFIER_NAME_MISMATCH = 40;
    static readonly DUPLICATED_ATTRIBUTE_NAME_FOUND = 41;
    static readonly INVALID_SIGNATURE = 42;
    static readonly UNEXPECTED_REFERENCE = 45;

    constructor(
        message: string,
        readonly code: number = 0,
    ) {
        super(message);
        this.name = 'ValidationError';
    }
}

/** OneLogin\Saml2\Error: the message is a vsprintf() format. */
export class SamlError extends Error {
    static readonly SETTINGS_INVALID = 1;
    static readonly REDIRECT_INVALID_URL = 5;
    static readonly SAML_SINGLE_LOGOUT_NOT_SUPPORTED = 7;
    static readonly PRIVATE_KEY_NOT_FOUND = 8;

    constructor(
        message: string,
        readonly code: number = 0,
        args: string[] = [],
    ) {
        let i = 0;
        super(message.replace(/%s/g, () => args[i++] ?? ''));
        this.name = 'SamlError';
    }
}

// ---------------------------------------------------------------- PHP helpers

/** PHP's empty() for the values php-saml checks: null, '', '0', false, an empty array. */
export function phpEmpty(value: unknown): boolean {
    return value === null || value === undefined || value === '' || value === '0' || value === false || value === 0 || (Array.isArray(value) && value.length === 0);
}

/** Laravel's blank() / filled() for model attributes. */
export function blank(value: unknown): boolean {
    if (value === null || value === undefined) return true;
    if (typeof value === 'string') return value.trim() === '';
    if (Array.isArray(value)) return value.length === 0;
    return false;
}

export function filled(value: unknown): boolean {
    return !blank(value);
}

/** urlencode(): everything but A-Z a-z 0-9 - _ . is %XX, a space is +. */
export function urlencode(value: string): string {
    let out = '';
    for (const byte of Buffer.from(value, 'utf8')) {
        if ((byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a) || byte === 0x2d || byte === 0x2e || byte === 0x5f) {
            out += String.fromCharCode(byte);
        } else if (byte === 0x20) {
            out += '+';
        } else {
            out += '%' + byte.toString(16).toUpperCase().padStart(2, '0');
        }
    }
    return out;
}

/** urldecode(): + is a space, %XX a byte (a malformed % stays), read back as UTF-8. */
export function urldecode(value: string): string {
    const bytes: number[] = [];
    for (let i = 0; i < value.length; i++) {
        const ch = value[i];
        if (ch === '+') {
            bytes.push(0x20);
        } else if (ch === '%' && /^[0-9A-Fa-f]{2}$/.test(value.slice(i + 1, i + 3))) {
            bytes.push(parseInt(value.slice(i + 1, i + 3), 16));
            i += 2;
        } else {
            bytes.push(...Buffer.from(ch, 'utf8'));
        }
    }
    return Buffer.from(bytes).toString('utf8');
}

/**
 * base64_decode($value, true): tab, LF, CR and space are skipped; any other character outside
 * the alphabet, anything after padding, a lone trailing character or wrong padding fails.
 */
export function base64DecodeStrict(value: string): Buffer | null {
    let data = '';
    let padding = 0;
    for (const ch of value) {
        if (ch === '=') {
            padding++;
            continue;
        }
        if (ch === '\t' || ch === '\n' || ch === '\r' || ch === ' ') continue;
        if (!/[A-Za-z0-9+/]/.test(ch) || padding > 0) return null;
        data += ch;
    }
    if (data.length % 4 === 1) return null;
    if (padding > 0 && (padding > 2 || (data.length + padding) % 4 !== 0)) return null;
    return Buffer.from(data, 'base64');
}

/** base64_decode($value): characters outside the alphabet are skipped. */
export function base64DecodeLoose(value: string): Buffer {
    return Buffer.from(value.replace(/[^A-Za-z0-9+/]/g, ''), 'base64');
}

/** gzdeflate(): raw DEFLATE. */
export function gzdeflate(data: string): Buffer {
    return zlib.deflateRawSync(Buffer.from(data, 'utf8'));
}

/** gzinflate(): raw DEFLATE back, or false (also past 1 MiB). */
export function gzinflate(data: Buffer): string | false {
    try {
        return zlib.inflateRawSync(data, { maxOutputLength: 1_048_576 }).toString('utf8');
    } catch {
        return false;
    }
}

/** htmlspecialchars($value, ENT_QUOTES), Laravel's e(). */
export function escapeHtml(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

/** htmlentities() for ValidationError messages: the HTML specials only. */
export function htmlentities(value: string): string {
    return escapeHtml(value);
}

/** Text as libxml's saveXML writes it. */
function escapeXmlText(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');
}

/** An attribute value as libxml's saveXML writes it. */
function escapeXmlAttribute(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;').replace(/\t/g, '&#9;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;');
}

function chunkSplit(value: string, length = 64, end = '\n'): string {
    let out = '';
    for (let i = 0; i < value.length; i += length) out += value.slice(i, i + length) + end;
    return out;
}

// ---------------------------------------------------------------- XML

const NAMESPACES: Record<string, string> = {
    samlp: Constants.NS_SAMLP,
    saml: Constants.NS_SAML,
    ds: Constants.NS_DS,
    xenc: Constants.NS_XENC,
    xsi: Constants.NS_XSI,
    xs: Constants.NS_XS,
    md: Constants.NS_MD,
};
const select = xpath.useNamespaces(NAMESPACES);

const XXE_MESSAGE = 'Detected use of DOCTYPE/ENTITY in XML, disabled to prevent XXE/XEE attacks';

function namespaceWellFormed(root: Element): boolean {
    const stack: Element[] = [root];
    while (stack.length > 0) {
        const element = stack.pop() as Element;
        if (element.nodeName.includes(':') && !element.namespaceURI) return false;
        const attributes = element.attributes;
        for (let i = 0; i < attributes.length; i++) {
            const attr = attributes.item(i);
            if (attr !== null && attr.name.includes(':') && !attr.name.startsWith('xmlns:') && !attr.namespaceURI) return false;
        }
        for (let node = element.firstChild; node !== null; node = node.nextSibling) {
            if (node.nodeType === 1) stack.push(node as Element);
        }
    }
    return true;
}

/**
 * Utils::loadXML: the document, or false when it isn't well-formed. A DOCTYPE throws (php-saml's
 * XXE guard); xmldom expands no entities beyond XML's own.
 */
export function loadXML(xml: string): Document | false {
    const errors: string[] = [];
    let doc: Document;
    try {
        doc = new DOMParser({
            errorHandler: (_level: string, message: unknown) => {
                errors.push(String(message));
            },
        }).parseFromString(xml, 'text/xml');
    } catch {
        return false;
    }
    if (doc.doctype) throw new Error(XXE_MESSAGE);
    for (let node = doc.firstChild; node !== null; node = node.nextSibling) {
        if (node.nodeType === 10) throw new Error(XXE_MESSAGE);
    }
    if (errors.length > 0 || !doc.documentElement || !namespaceWellFormed(doc.documentElement)) return false;
    return doc;
}

/**
 * The node as XML. xmldom writes a CR in text as a raw CR, which a parser reads back as LF; libxml
 * writes &#13;, so do that (a signature over the text depends on it).
 */
export function serializeNode(node: Node): string {
    const texts: Text[] = [];
    const walk = (current: Node): void => {
        for (let child = current.firstChild; child !== null; child = child.nextSibling) {
            if (child.nodeType === 3 && (child as Text).data.includes('\r')) texts.push(child as Text);
            else if (child.nodeType === 1) walk(child);
        }
    };
    if (node.nodeType === 3 && (node as Text).data.includes('\r')) texts.push(node as Text);
    walk(node);
    if (texts.length === 0) return new XMLSerializer().serializeToString(node);

    const token = `${crypto.randomBytes(12).toString('hex')}`;
    const saved = texts.map((text) => text.data);
    texts.forEach((text) => {
        const data = text.data.replace(/\r/g, token);
        text.data = data;
        text.nodeValue = data;
    });
    try {
        return new XMLSerializer().serializeToString(node).split(token).join('&#13;');
    } finally {
        texts.forEach((text, i) => {
            text.data = saved[i];
            text.nodeValue = saved[i];
        });
    }
}

/** DOMDocument::saveXML(). */
export function saveXML(doc: Document): string {
    let out = '<?xml version="1.0"?>\n';
    for (let node = doc.firstChild; node !== null; node = node.nextSibling) {
        if (node.nodeType === 7 && (node as ProcessingInstruction).target === 'xml') continue;
        if (node.nodeType === 3) continue;
        out += serializeNode(node) + '\n';
    }
    return out;
}

export function createDocument(): Document {
    return new DOMImplementation().createDocument(null, '', null);
}

/** Utils::query: the elements an XPath (prefixes samlp, saml, ds, xenc, xsi, xs, md) selects. */
export function query(context: Node, expression: string): Element[] {
    const result = select(expression, context);
    return Array.isArray(result) ? result.filter((node): node is Element => node.nodeType === 1) : [];
}

/** getElementsByTagName($localName): the descendant elements with that local name, in any namespace. */
export function elementsByLocalName(root: Node, localName: string): Element[] {
    const out: Element[] = [];
    const walk = (current: Node): void => {
        for (let child = current.firstChild; child !== null; child = child.nextSibling) {
            if (child.nodeType !== 1) continue;
            if (((child as Element).localName ?? child.nodeName) === localName) out.push(child as Element);
            walk(child);
        }
    };
    walk(root);
    return out;
}

/** The first child element with that namespace and local name. */
export function childElement(element: Element, namespace: string, localName: string): Element | null {
    for (let node = element.firstChild; node !== null; node = node.nextSibling) {
        if (node.nodeType === 1 && ((node as Element).namespaceURI ?? null) === namespace && (node as Element).localName === localName) return node as Element;
    }
    return null;
}

/** "{namespace}localName" of an element (a Document parent gives "{}"). */
export function qualifiedTag(node: Node | null): string {
    if (node === null || node.nodeType !== 1) return '{}';
    return `{${(node as Element).namespaceURI ?? ''}}${(node as Element).localName ?? ''}`;
}

/** Utils::treeCopyReplace: a copy of $source takes $target's place. */
export function treeCopyReplace(target: Node, source: Node): Node {
    const parent = target.parentNode;
    if (parent === null || target.ownerDocument === null) throw new Error('Illegal argument targetNode. It has no parentNode.');
    const copy = target.ownerDocument.importNode(source, true);
    parent.insertBefore(copy, target);
    parent.removeChild(target);
    return copy;
}

// ---------------------------------------------------------------- Utils

export function getStringBetween(value: string, start: string, end: string): string {
    const str = ' ' + value;
    const found = str.indexOf(start);
    if (found <= 0) return '';
    const ini = found + start.length;
    const endAt = str.indexOf(end, ini);
    const length = endAt === -1 ? -ini : endAt - ini;
    return length >= 0 ? str.substr(ini, length) : str.slice(ini, Math.max(ini, str.length + length));
}

/** Utils::formatCert. */
export function formatCert(cert: string, heads = true): string {
    let body = cert;
    if (body.includes('-----BEGIN CERTIFICATE-----')) body = getStringBetween(body, '-----BEGIN CERTIFICATE-----', '-----END CERTIFICATE-----');
    body = body.replace(/[\r\n ]/g, '');
    if (heads && body !== '') body = '-----BEGIN CERTIFICATE-----\n' + chunkSplit(body) + '-----END CERTIFICATE-----\n';
    return body;
}

/** Utils::formatPrivateKey. */
export function formatPrivateKey(key: string, heads = true): string {
    let body = key.replace(/[\r\n]/g, '');
    if (phpEmpty(body)) return body;
    for (const label of ['PRIVATE KEY', 'RSA PRIVATE KEY']) {
        if (body.includes(`-----BEGIN ${label}-----`)) {
            body = getStringBetween(body, `-----BEGIN ${label}-----`, `-----END ${label}-----`).replace(/ /g, '');
            return heads ? `-----BEGIN ${label}-----\n` + chunkSplit(body) + `-----END ${label}-----\n` : body;
        }
    }
    body = body.replace(/ /g, '');
    return heads ? '-----BEGIN RSA PRIVATE KEY-----\n' + chunkSplit(body) + '-----END RSA PRIVATE KEY-----\n' : body;
}

/** Utils::generateUniqueID. */
export function generateUniqueID(): string {
    return 'ONELOGIN_' + crypto.createHash('sha1').update(crypto.randomBytes(20)).digest('hex');
}

/** Utils::parseTime2SAML. */
export function parseTime2SAML(timestamp: number): string {
    return new Date(timestamp * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Utils::parseSAML2Time: unix seconds, null for an empty value; anything but the strict form throws. */
export function parseSAML2Time(value: string | null | undefined): number | null {
    if (phpEmpty(value)) return null;
    const m = /^(\d\d\d\d)-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d+)?Z$/.exec(value as string);
    if (m === null) throw new Error('Invalid SAML2 timestamp passed to parseSAML2Time: ' + value);
    return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])) / 1000);
}

/** Utils::getStatus. */
export function getStatus(dom: Document): { code: string; msg: string } {
    if (query(dom, '/samlp:Response/samlp:Status').length !== 1) {
        throw new ValidationError('Missing Status on response', ValidationError.MISSING_STATUS);
    }
    const codes = query(dom, '/samlp:Response/samlp:Status/samlp:StatusCode');
    if (codes.length !== 1) {
        throw new ValidationError('Missing Status Code on response', ValidationError.MISSING_STATUS_CODE);
    }
    const status = { code: codes[0].getAttribute('Value') ?? '', msg: '' };
    const messages = query(dom, '/samlp:Response/samlp:Status/samlp:StatusMessage');
    if (messages.length === 0) {
        const sub = query(dom, '/samlp:Response/samlp:Status/samlp:StatusCode/samlp:StatusCode');
        if (sub.length === 1) status.msg = sub[0].getAttribute('Value') ?? '';
    } else if (messages.length === 1) {
        status.msg = messages[0].textContent ?? '';
    }
    return status;
}

const HOST_LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
const HOST_NAME = new RegExp(`^${HOST_LABEL}(?:\\.${HOST_LABEL})*\\.?$`);

/** filter_var($url, FILTER_VALIDATE_URL), near enough. */
export function filterValidateUrl(url: string): boolean {
    if (!/^[\x21-\x7e]+$/.test(url)) return false;
    const m = /^([A-Za-z][A-Za-z0-9+.-]*):(\/\/([^/?#]*))?/.exec(url);
    if (m === null) return false;
    try {
        new URL(url);
    } catch {
        return false;
    }
    const scheme = m[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') return true;
    const authority = m[3];
    if (authority === undefined) return false;
    const hostPort = authority.includes('@') ? authority.slice(authority.lastIndexOf('@') + 1) : authority;
    const host = hostPort.startsWith('[') ? hostPort.slice(0, hostPort.indexOf(']') + 1) : hostPort.replace(/:\d*$/, '');
    return host.startsWith('[') ? /^\[[0-9A-Fa-f:.]+\]$/.test(host) : HOST_NAME.test(host);
}

/** Utils::redirect($url, $parameters, true): the URL with the parameters added. */
export function redirect(url: string, parameters: Record<string, string | null> = {}): string {
    const wrongProtocol = !/^https?:\/\//i.test(url);
    const valid = filterValidateUrl(url);
    if (wrongProtocol || !valid) {
        throw new SamlError('Redirect to invalid URL: ' + (valid ? url : ''), SamlError.REDIRECT_INVALID_URL);
    }
    let out = url;
    let prefix = url.includes('?') ? '&' : '?';
    for (const [name, value] of Object.entries(parameters)) {
        const param = value === null ? urlencode(name) : urlencode(name) + '=' + urlencode(value);
        if (param !== '') {
            out += prefix + param;
            prefix = '&';
        }
    }
    return out;
}

/**
 * The URL php-saml takes as "the current one" (Utils::setSelfProtocol/Host/Port and
 * $_SERVER['REQUEST_URI']): SamlClient::atUrl pins it to the ACS URL for one synchronous check.
 */
export const SelfUrl = {
    current: null as string | null,

    /** Pin the current URL to $url (parse_url's scheme, host, port and path); the previous value comes back. */
    pin(url: string): string | null {
        const previous = SelfUrl.current;
        const m = /^(?:([A-Za-z][A-Za-z0-9+.-]*):)?(?:\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)(?::(\d*))?)?([^?#]*)/.exec(url);
        const scheme = m?.[1] || 'https';
        const host = m?.[2] ?? '';
        const port = m?.[3] ? Number(m[3]) : scheme === 'https' ? 443 : 80;
        const path = m?.[4] || '/';
        const protocol = scheme === 'https' ? 'https' : 'http';
        SelfUrl.current = `${protocol}://${host}${port !== 80 && port !== 443 ? `:${port}` : ''}${path}`;
        return previous;
    },

    restore(previous: string | null): void {
        SelfUrl.current = previous;
    },

    /** Utils::getSelfRoutedURLNoQuery (and getSelfURLNoQuery, which has no other meaning here). */
    routedNoQuery(): string {
        const current = SelfUrl.current ?? '';
        const at = current.indexOf('?');
        return at === -1 ? current : current.slice(0, at);
    },
};

// ---------------------------------------------------------------- signatures

function rsaSignature(name: string, digest: string): new () => SignatureAlgorithm {
    class RsaSignature {
        getSignature(signedInfo: crypto.BinaryLike, privateKey: crypto.KeyLike): string {
            return crypto.createSign(digest).update(signedInfo).sign(privateKey, 'base64');
        }

        verifySignature(material: string, key: crypto.KeyLike, signatureValue: string): boolean {
            try {
                return crypto.createVerify(digest).update(material).verify(key, signatureValue, 'base64');
            } catch {
                return false;
            }
        }

        getAlgorithmName(): string {
            return name;
        }
    }
    return RsaSignature as unknown as new () => SignatureAlgorithm;
}

function digest(name: string, algorithm: string): new () => HashAlgorithm {
    class Digest {
        getHash(xml: string): string {
            return crypto.createHash(algorithm).update(xml, 'utf8').digest('base64');
        }

        getAlgorithmName(): string {
            return name;
        }
    }
    return Digest;
}

/** The signature methods validateSign() and the redirect signatures take, with their digest. */
export const SIGNATURE_DIGESTS: Record<string, string> = {
    [XMLSecurityKey.RSA_SHA1]: 'sha1',
    [XMLSecurityKey.RSA_SHA256]: 'sha256',
    [XMLSecurityKey.RSA_SHA384]: 'sha384',
    [XMLSecurityKey.RSA_SHA512]: 'sha512',
};

const DIGESTS: Record<string, string> = {
    [XMLSecurityDSig.SHA1]: 'sha1',
    [XMLSecurityDSig.SHA256]: 'sha256',
    [XMLSecurityDSig.SHA384]: 'sha384',
    [XMLSecurityDSig.SHA512]: 'sha512',
};

const CANONICALIZATIONS: readonly string[] = [XMLSecurityDSig.C14N, XMLSecurityDSig.C14N_COMMENTS, XMLSecurityDSig.EXC_C14N, XMLSecurityDSig.EXC_C14N_COMMENTS];
const TRANSFORMS: readonly string[] = [...CANONICALIZATIONS, XMLSecurityDSig.ENVELOPED];

function signedXml(options: SignedXmlOptions): SignedXml {
    const sig = new SignedXml({ ...options, getCertFromKeyInfo: () => null });
    sig.SignatureAlgorithms = Object.fromEntries(Object.entries(SIGNATURE_DIGESTS).map(([name, hash]) => [name, rsaSignature(name, `RSA-${hash.toUpperCase()}`)]));
    sig.HashAlgorithms = Object.fromEntries(Object.entries(DIGESTS).map(([name, hash]) => [name, digest(name, hash)]));
    return sig;
}

const INVALID_SIGNATURE_VALUE = 'invalid signature: the signature value';

/**
 * Utils::validateSign($xml, null, null, null, $xpath, $certs): whether the Signature the XPath
 * selects verifies with one of the certificates. A digest that doesn't match throws "Reference
 * validation failed" (XMLSecurityDSig::validateReference); other problems throw too.
 */
export function validateSign(xml: string, signatureXpath: string, certs: readonly (string | null | undefined)[]): boolean {
    const dom = loadXML(xml);
    if (dom === false) throw new Error('Error parsing xml string');
    const signature = query(dom, signatureXpath)[0];
    if (signature === undefined) throw new Error('Cannot locate Signature Node');

    const method = query(signature, './ds:SignedInfo/ds:SignatureMethod')[0]?.getAttribute('Algorithm') ?? '';
    if (SIGNATURE_DIGESTS[method] === undefined) throw new Error('Unsupported signing algorithm.');
    const c14n = query(signature, './ds:SignedInfo/ds:CanonicalizationMethod')[0]?.getAttribute('Algorithm') ?? '';
    if (!CANONICALIZATIONS.includes(c14n)) throw new Error('Unsupported canonicalization method ' + c14n + '.');
    const references = query(signature, './ds:SignedInfo/ds:Reference');
    if (references.length === 0) throw new Error('Reference nodes not found');
    const parent = signature.parentNode;
    const parentId = parent !== null && parent.nodeType === 1 ? ((parent as Element).getAttribute('ID') ?? '') : '';
    for (const reference of references) {
        const uri = reference.getAttribute('URI') ?? '';
        if (uri !== '' && (parentId === '' || uri !== '#' + parentId)) throw new Error('Reference validation failed');
        for (const transform of query(reference, './ds:Transforms/ds:Transform')) {
            const algorithm = transform.getAttribute('Algorithm') ?? '';
            if (!TRANSFORMS.includes(algorithm)) throw new Error('Unsupported transform ' + algorithm + '.');
        }
        const digestMethod = query(reference, './ds:DigestMethod')[0]?.getAttribute('Algorithm') ?? '';
        if (DIGESTS[digestMethod] === undefined) throw new Error('Unsupported digest method ' + digestMethod + '.');
    }

    for (const cert of certs) {
        if (cert === null || cert === undefined || phpEmpty(cert)) continue;
        const sig = signedXml({ publicCert: formatCert(cert) });
        sig.loadSignature(signature);
        let verified: boolean;
        try {
            verified = sig.checkSignature(xml);
        } catch (e) {
            if (e instanceof Error && e.message.startsWith(INVALID_SIGNATURE_VALUE)) continue;
            throw e;
        }
        if (!verified) throw new Error('Reference validation failed');
        return true;
    }
    return false;
}

/**
 * Utils::addSign: the message signed (enveloped, exclusive c14n, the certificate in KeyInfo), the
 * Signature right after the root's saml:Issuer.
 */
export function addSign(xml: string, key: string, cert: string, signAlgorithm: string = XMLSecurityKey.RSA_SHA256, digestAlgorithm: string = XMLSecurityDSig.SHA256): string {
    const dom = loadXML(xml);
    if (dom === false) throw new Error('Error parsing xml string');
    const root = dom.documentElement;
    const sig = signedXml({
        privateKey: formatPrivateKey(key),
        publicCert: formatCert(cert),
        signatureAlgorithm: signAlgorithm,
        canonicalizationAlgorithm: XMLSecurityDSig.EXC_C14N,
    });
    sig.addReference({ xpath: '/*', transforms: [XMLSecurityDSig.ENVELOPED, XMLSecurityDSig.EXC_C14N], digestAlgorithm });
    const afterIssuer = ['AuthnRequest', 'Response', 'LogoutRequest', 'LogoutResponse'].includes(root.localName) && query(dom, '/*/saml:Issuer').length === 1;
    sig.computeSignature(serializeNode(root), {
        prefix: 'ds',
        location: afterIssuer
            ? { reference: `/*/*[local-name(.)='Issuer' and namespace-uri(.)='${Constants.NS_SAML}']`, action: 'after' }
            : { reference: '/*', action: 'prepend' },
    });
    return '<?xml version="1.0"?>\n' + sig.getSignedXml() + '\n';
}

/** Auth::buildMessageSignature: the redirect binding's signature over the urlencoded parameters. */
export function buildMessageSignature(key: string, message: string, relayState: string | null, signAlgorithm: string, type: 'SAMLRequest' | 'SAMLResponse'): string {
    if (phpEmpty(key)) {
        throw new SamlError(`Trying to sign the SAML ${type === 'SAMLRequest' ? 'Request' : 'Response'} but can't load the SP private key`, SamlError.PRIVATE_KEY_NOT_FOUND);
    }
    const hash = SIGNATURE_DIGESTS[signAlgorithm];
    if (hash === undefined) throw new Error('Invalid Key Type');
    let signed = `${type}=${urlencode(message)}`;
    if (relayState !== null) signed += `&RelayState=${urlencode(relayState)}`;
    signed += `&SigAlg=${urlencode(signAlgorithm)}`;
    return crypto.sign(hash, Buffer.from(signed, 'utf8'), formatPrivateKey(key)).toString('base64');
}

// ---------------------------------------------------------------- Settings

export interface SamlServiceSettings {
    url: string;
    binding: string;
    responseUrl?: string;
}

export interface SamlSecuritySettings {
    authnRequestsSigned: boolean;
    logoutRequestSigned: boolean;
    logoutResponseSigned: boolean;
    wantAssertionsEncrypted: boolean;
    wantAssertionsSigned: boolean;
    wantMessagesSigned: boolean;
    wantNameId: boolean;
    wantNameIdEncrypted?: boolean;
    wantXMLValidation: boolean;
    requestedAuthnContext: false;
    destinationStrictlyMatches: boolean;
    relaxDestinationValidation: boolean;
    rejectUnsolicitedResponsesWithInResponseTo: boolean;
    allowRepeatAttributeName: boolean;
    signatureAlgorithm: string;
    digestAlgorithm: string;
}

/** The settings array SamlClient::settings builds. */
export interface SamlSettingsArray {
    strict: boolean;
    debug: boolean;
    sp: {
        entityId: string;
        assertionConsumerService: SamlServiceSettings;
        singleLogoutService?: SamlServiceSettings;
        NameIDFormat: string;
        x509cert: string;
        privateKey: string;
    };
    idp: {
        entityId: string;
        singleSignOnService: SamlServiceSettings;
        singleLogoutService?: SamlServiceSettings;
        x509certMulti: { signing: string[] };
    };
    security: SamlSecuritySettings;
}

/** OneLogin\Saml2\Settings, for the settings array SamlClient builds (no file settings, no fingerprints). */
export class Settings {
    private readonly sp: SamlSettingsArray['sp'];
    private readonly idp: SamlSettingsArray['idp'];
    private readonly security: SamlSecuritySettings;
    private readonly strict: boolean;

    constructor(settings: SamlSettingsArray) {
        const errors = [...Settings.checkSPSettings(settings), ...Settings.checkIdPSettings(settings)];
        if (errors.length > 0) {
            throw new SamlError('Invalid array settings: %s', SamlError.SETTINGS_INVALID, [errors.join(', ')]);
        }
        this.strict = settings.strict;
        this.security = { wantNameIdEncrypted: false, ...settings.security };
        this.sp = {
            ...settings.sp,
            x509cert: formatCert(settings.sp.x509cert),
            privateKey: formatPrivateKey(settings.sp.privateKey),
        };
        this.idp = {
            ...settings.idp,
            x509certMulti: { signing: settings.idp.x509certMulti.signing.map((cert) => formatCert(cert)) },
        };
    }

    private static checkIdPSettings(settings: SamlSettingsArray): string[] {
        const errors: string[] = [];
        const idp = settings.idp;
        if (phpEmpty(idp.entityId)) errors.push('idp_entityId_not_found');
        if (phpEmpty(idp.singleSignOnService.url)) errors.push('idp_sso_not_found');
        else if (!filterValidateUrl(idp.singleSignOnService.url)) errors.push('idp_sso_url_invalid');
        const slo = idp.singleLogoutService;
        if (slo !== undefined && !phpEmpty(slo.url) && !filterValidateUrl(slo.url)) errors.push('idp_slo_url_invalid');
        if (slo?.responseUrl !== undefined && !phpEmpty(slo.responseUrl) && !filterValidateUrl(slo.responseUrl)) errors.push('idp_slo_response_url_invalid');
        if (idp.x509certMulti.signing.length === 0) errors.push('idp_cert_or_fingerprint_not_found_and_required');
        return errors;
    }

    private static checkSPSettings(settings: SamlSettingsArray): string[] {
        const errors: string[] = [];
        const sp = settings.sp;
        const security = settings.security;
        if (phpEmpty(sp.entityId)) errors.push('sp_entityId_not_found');
        if (phpEmpty(sp.assertionConsumerService.url)) errors.push('sp_acs_not_found');
        else if (!filterValidateUrl(sp.assertionConsumerService.url)) errors.push('sp_acs_url_invalid');
        if (sp.singleLogoutService !== undefined && !filterValidateUrl(sp.singleLogoutService.url)) errors.push('sp_sls_url_invalid');
        const signs = security.authnRequestsSigned || security.logoutRequestSigned || security.logoutResponseSigned || security.wantAssertionsEncrypted || security.wantNameIdEncrypted === true;
        if (signs && (phpEmpty(sp.privateKey) || phpEmpty(sp.x509cert))) errors.push('sp_certs_not_found_and_required');
        return errors;
    }

    isStrict(): boolean {
        return this.strict;
    }

    getSPData(): SamlSettingsArray['sp'] {
        return this.sp;
    }

    getIdPData(): SamlSettingsArray['idp'] {
        return this.idp;
    }

    getSecurityData(): SamlSecuritySettings {
        return this.security;
    }

    getSPkey(): string | null {
        return phpEmpty(this.sp.privateKey) ? null : this.sp.privateKey;
    }

    getSPcert(): string | null {
        return phpEmpty(this.sp.x509cert) ? null : this.sp.x509cert;
    }

    getIdPSSOUrl(): string {
        return this.idp.singleSignOnService.url;
    }

    getIdPSLOUrl(): string | null {
        return this.idp.singleLogoutService?.url ?? null;
    }

    getIdPSLOResponseUrl(): string | null {
        const response = this.idp.singleLogoutService?.responseUrl;
        return response !== undefined && !phpEmpty(response) ? response : this.getIdPSLOUrl();
    }
}

// ---------------------------------------------------------------- messages

/** OneLogin\Saml2\AuthnRequest (no ProviderName, no RequestedAuthnContext: SamlClient sets neither). */
export class AuthnRequest {
    readonly id: string;
    private readonly xml: string;

    constructor(settings: Settings, forceAuthn = false, isPassive = false, setNameIdPolicy = true, nameIdValueReq: string | null = null) {
        const sp = settings.getSPData();
        const security = settings.getSecurityData();
        this.id = generateUniqueID();
        const issueInstant = parseTime2SAML(time());

        const subject =
            nameIdValueReq !== null
                ? `\n     <saml:Subject>\n        <saml:NameID Format="${sp.NameIDFormat}">${escapeXmlText(nameIdValueReq)}</saml:NameID>\n        <saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"></saml:SubjectConfirmation>\n    </saml:Subject>`
                : '';
        const policyFormat = security.wantNameIdEncrypted ? Constants.NAMEID_ENCRYPTED : sp.NameIDFormat;
        const nameIdPolicy = setNameIdPolicy ? `\n    <samlp:NameIDPolicy\n        Format="${policyFormat}"\n        AllowCreate="true" />` : '';
        const force = forceAuthn ? '\n    ForceAuthn="true"' : '';
        const passive = isPassive ? '\n    IsPassive="true"' : '';

        this.xml = `<samlp:AuthnRequest
    xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol"
    xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"
    ID="${this.id}"
    Version="2.0"
${force}${passive}
    IssueInstant="${issueInstant}"
    Destination="${escapeHtml(settings.getIdPSSOUrl())}"
    ProtocolBinding="${sp.assertionConsumerService.binding}"
    AssertionConsumerServiceURL="${escapeHtml(sp.assertionConsumerService.url)}">
    <saml:Issuer>${escapeHtml(sp.entityId)}</saml:Issuer>${subject}${nameIdPolicy}
</samlp:AuthnRequest>`;
    }

    /** Deflated and base64-encoded (php-saml compresses requests by default). */
    getRequest(deflate = true): string {
        return (deflate ? gzdeflate(this.xml) : Buffer.from(this.xml, 'utf8')).toString('base64');
    }

    getId(): string {
        return this.id;
    }

    getXML(): string {
        return this.xml;
    }
}

/** Utils::generateNameId without encryption: <saml:NameID ...>value</saml:NameID>. */
export function generateNameId(value: string, spNameQualifier: string | null, format: string | null = null, nameQualifier: string | null = null): string {
    let attributes = '';
    if (spNameQualifier !== null) attributes += ` SPNameQualifier="${escapeXmlAttribute(spNameQualifier)}"`;
    if (nameQualifier !== null) attributes += ` NameQualifier="${escapeXmlAttribute(nameQualifier)}"`;
    if (format !== null) attributes += ` Format="${escapeXmlAttribute(format)}"`;
    return `<saml:NameID${attributes}>${escapeXmlText(value)}</saml:NameID>`;
}

/** OneLogin\Saml2\LogoutRequest, building one (SamlLogout reads the IdP's itself). */
export class LogoutRequest {
    readonly id: string;
    private readonly xml: string;

    constructor(
        settings: Settings,
        nameId: string | null = null,
        sessionIndex: string | null = null,
        nameIdFormat: string | null = null,
        nameIdNameQualifier: string | null = null,
        nameIdSPNameQualifier: string | null = null,
    ) {
        const sp = settings.getSPData();
        const idp = settings.getIdPData();
        this.id = generateUniqueID();
        const issueInstant = parseTime2SAML(time());

        let value = nameId;
        let format = nameIdFormat;
        let nameQualifier = nameIdNameQualifier;
        let spNameQualifier = nameIdSPNameQualifier;
        if (!phpEmpty(value)) {
            if (phpEmpty(format) && sp.NameIDFormat !== Constants.NAMEID_UNSPECIFIED) format = sp.NameIDFormat;
        } else {
            value = idp.entityId;
            format = Constants.NAMEID_ENTITY;
        }
        if (!phpEmpty(format) && format === Constants.NAMEID_ENTITY) {
            nameQualifier = null;
            spNameQualifier = null;
        }
        if (!phpEmpty(format) && format === Constants.NAMEID_UNSPECIFIED) format = null;

        const nameIdXml = generateNameId(value as string, spNameQualifier, phpEmpty(format) ? null : format, nameQualifier);
        const sessionIndexXml = sessionIndex !== null ? `<samlp:SessionIndex>${escapeXmlText(sessionIndex)}</samlp:SessionIndex>` : '';

        this.xml = `<samlp:LogoutRequest
    xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol"
    xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"
    ID="${this.id}"
    Version="2.0"
    IssueInstant="${issueInstant}"
    Destination="${escapeHtml(settings.getIdPSLOUrl() ?? '')}">
    <saml:Issuer>${escapeHtml(sp.entityId)}</saml:Issuer>
    ${nameIdXml}
    ${sessionIndexXml}
</samlp:LogoutRequest>`;
    }

    getRequest(deflate = true): string {
        return (deflate ? gzdeflate(this.xml) : Buffer.from(this.xml, 'utf8')).toString('base64');
    }

    getXML(): string {
        return this.xml;
    }
}

/** OneLogin\Saml2\LogoutResponse, building one. */
export class LogoutResponse {
    id = '';
    private xml = '';

    constructor(private readonly settings: Settings) {}

    build(inResponseTo: string): void {
        const sp = this.settings.getSPData();
        this.id = generateUniqueID();
        const issueInstant = parseTime2SAML(time());
        this.xml = `<samlp:LogoutResponse xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol"
                  xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"
                  ID="${this.id}"
                  Version="2.0"
                  IssueInstant="${issueInstant}"
                  Destination="${escapeHtml(this.settings.getIdPSLOResponseUrl() ?? '')}"
                  InResponseTo="${escapeHtml(inResponseTo)}"
                  >
    <saml:Issuer>${escapeHtml(sp.entityId)}</saml:Issuer>
    <samlp:Status>
        <samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success" />
    </samlp:Status>
</samlp:LogoutResponse>`;
    }

    /** Deflated (php-saml compresses responses by default) and base64-encoded. */
    getResponse(deflate = true): string {
        return (deflate ? gzdeflate(this.xml) : Buffer.from(this.xml, 'utf8')).toString('base64');
    }

    getXML(): string {
        return this.xml;
    }
}

export const Metadata = {
    TIME_VALID: 172800,
    TIME_CACHED: 604800,

    /** Metadata::builder($sp, $authnsign, $wsign), without contacts, organization or attribute services. */
    builder(sp: { entityId: string; assertionConsumerService: SamlServiceSettings; singleLogoutService?: SamlServiceSettings; NameIDFormat: string }, authnsign = false, wsign = false): string {
        const validUntil = parseTime2SAML(time() + Metadata.TIME_VALID);
        const sls =
            sp.singleLogoutService !== undefined
                ? `        <md:SingleLogoutService Binding="${sp.singleLogoutService.binding}"
                                Location="${escapeHtml(sp.singleLogoutService.url)}" />
`
                : '';
        return `<?xml version="1.0"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata"
                     validUntil="${validUntil}"
                     cacheDuration="PT${Metadata.TIME_CACHED}S"
                     entityID="${escapeHtml(sp.entityId)}">
    <md:SPSSODescriptor AuthnRequestsSigned="${authnsign ? 'true' : 'false'}" WantAssertionsSigned="${wsign ? 'true' : 'false'}" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
${sls}        <md:NameIDFormat>${sp.NameIDFormat}</md:NameIDFormat>
        <md:AssertionConsumerService Binding="${sp.assertionConsumerService.binding}"
                                     Location="${escapeHtml(sp.assertionConsumerService.url)}"
                                     index="1" />
    </md:SPSSODescriptor>
</md:EntityDescriptor>`;
    },
};

export interface IdPMetadata {
    idp?: {
        entityId?: string;
        singleSignOnService?: { url: string; binding: string };
        singleLogoutService?: { url: string; binding: string; responseUrl?: string };
        x509certMulti?: { signing?: string[]; encryption?: string[] };
        x509cert?: string;
    };
    sp?: { NameIDFormat: string };
}

export const IdPMetadataParser = {
    /** IdPMetadataParser::parseXML($xml): the first IDPSSODescriptor, redirect bindings preferred. */
    parseXML(xml: string, desiredSSOBinding: string = Constants.BINDING_HTTP_REDIRECT, desiredSLOBinding: string = Constants.BINDING_HTTP_REDIRECT): IdPMetadata {
        const info: IdPMetadata = {};
        try {
            const dom = loadXML(xml);
            if (dom === false) throw new Error('Error parsing metadata');

            const descriptor = query(dom, '//md:EntityDescriptor/md:IDPSSODescriptor')[0];
            if (descriptor === undefined) return info;
            const idp: NonNullable<IdPMetadata['idp']> = {};
            info.idp = idp;

            const parent = descriptor.parentNode as Element;
            const entityId = parent.hasAttribute('entityID') ? parent.getAttribute('entityID') : null;
            if (!phpEmpty(entityId)) idp.entityId = entityId as string;

            const endpoint = (name: string, binding: string): Element | undefined => {
                const preferred = query(descriptor, `./md:${name}`).filter((node) => node.getAttribute('Binding') === binding);
                return preferred[0] ?? query(descriptor, `./md:${name}`)[0];
            };
            const sso = endpoint('SingleSignOnService', desiredSSOBinding);
            if (sso !== undefined) idp.singleSignOnService = { url: sso.getAttribute('Location') ?? '', binding: sso.getAttribute('Binding') ?? '' };
            const slo = endpoint('SingleLogoutService', desiredSLOBinding);
            if (slo !== undefined) {
                idp.singleLogoutService = { url: slo.getAttribute('Location') ?? '', binding: slo.getAttribute('Binding') ?? '' };
                if (slo.hasAttribute('ResponseLocation')) idp.singleLogoutService.responseUrl = slo.getAttribute('ResponseLocation') ?? '';
            }

            const certificates = (exclude: string): string[] =>
                query(descriptor, './md:KeyDescriptor')
                    .filter((key) => !(key.getAttribute('use') ?? '').includes(exclude))
                    .flatMap((key) => query(key, './ds:KeyInfo/ds:X509Data/ds:X509Certificate'))
                    .map((node) => formatCert(node.textContent ?? '', false));
            const signing = certificates('encryption');
            const encryption = certificates('signing');
            const multi: { signing?: string[]; encryption?: string[] } = {};
            if (signing.length > 0) multi.signing = signing;
            if (encryption.length > 0) multi.encryption = encryption;
            idp.x509certMulti = multi;
            const kinds = Object.keys(multi).length;
            const single = (list?: string[]): boolean => list !== undefined && list.length === 1;
            if ((kinds === 1 && (single(multi.signing) || single(multi.encryption))) || (single(multi.signing) && single(multi.encryption) && multi.signing?.[0] === multi.encryption?.[0])) {
                idp.x509cert = multi.signing?.[0] ?? multi.encryption?.[0];
                delete idp.x509certMulti;
            }

            const formats = query(descriptor, './md:NameIDFormat');
            if (formats.length > 0) info.sp = { NameIDFormat: formats[0].textContent ?? '' };
        } catch (e) {
            throw new Error('Error parsing metadata. ' + (e instanceof Error ? e.message : String(e)));
        }
        return info;
    },
};
