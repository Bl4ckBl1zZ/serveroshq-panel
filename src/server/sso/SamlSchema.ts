/**
 * What OneLogin\Saml2\Utils::validateXML($dom, 'saml-schema-protocol-2.0.xsd') checks (php-saml 4.3
 * hands the document to libxml's XML Schema validator with saml-schema-protocol-2.0.xsd, which
 * imports saml-schema-assertion-2.0.xsd, xmldsig-core-schema.xsd and xenc-schema.xsd). There is no
 * XML Schema validator for Node without native code, so the element declarations of those four
 * schemas that a Response, LogoutRequest or LogoutResponse can contain are written out here and
 * checked the way XML Schema does: content models in order with their occurrence bounds, required
 * and undeclared attributes, attribute and text types (xs:ID unique across the document, NCName,
 * dateTime, base64Binary, integer, the enumerations), wildcards with their namespace constraint
 * and processContents, abstract elements (saml:Statement, saml:Condition, saml:BaseID, which need
 * an xsi:type from a schema php-saml doesn't load, so they fail there too), and nillable
 * AttributeValue.
 *
 * Looser than libxml, where nothing reads the content: ds:KeyValue, ds:RetrievalMethod,
 * ds:PGPData, ds:SPKIData, ds:Object, xenc:CipherReference, xenc:ReferenceList,
 * xenc:EncryptionProperties, xenc:AgreementMethod and saml:AuthnContextDecl take any content; an
 * xsi:type on an element of type anyType (AttributeValue) is checked only when it names an XML
 * Schema type; xs:anyURI takes any string (libxml rejects next to nothing there either). Like
 * libxml, any global element of the four schemas may be the root (samlp's request types other than
 * LogoutRequest aren't declared here, so they don't validate).
 */
const S = 'urn:oasis:names:tc:SAML:2.0:assertion';
const P = 'urn:oasis:names:tc:SAML:2.0:protocol';
const DS = 'http://www.w3.org/2000/09/xmldsig#';
const XENC = 'http://www.w3.org/2001/04/xmlenc#';
const XS = 'http://www.w3.org/2001/XMLSchema';
const XSI = 'http://www.w3.org/2001/XMLSchema-instance';
const XMLNS = 'http://www.w3.org/2000/xmlns/';

type SimpleType = 'string' | 'anyURI' | 'ID' | 'NCName' | 'dateTime' | 'base64Binary' | 'integer' | 'nonNegativeInteger' | 'decision';

type Particle =
    | { kind: 'el'; name: string; min: number; max: number }
    | { kind: 'seq' | 'choice'; items: Particle[]; min: number; max: number }
    | { kind: 'any'; ns: 'other' | 'any'; target: string; process: 'strict' | 'lax'; min: number; max: number };

type Content =
    | { kind: 'empty' }
    | { kind: 'simple'; type: SimpleType }
    | { kind: 'complex'; particle: Particle; mixed: boolean }
    | { kind: 'anyType' }
    | { kind: 'abstract' };

interface Decl {
    global: boolean;
    attrs: Record<string, { type: SimpleType; required?: boolean }>;
    /** anyAttribute namespace="##other" processContents="lax", relative to this namespace. */
    anyAttribute?: string;
    content: Content;
    nillable?: boolean;
}

const key = (ns: string, local: string): string => `${ns}|${local}`;
const el = (ns: string, local: string, min = 1, max = 1): Particle => ({ kind: 'el', name: key(ns, local), min, max });
const opt = (ns: string, local: string): Particle => el(ns, local, 0, 1);
const many = (ns: string, local: string, min = 0): Particle => el(ns, local, min, Infinity);
const seq = (items: Particle[], min = 1, max = 1): Particle => ({ kind: 'seq', items, min, max });
const choice = (items: Particle[], min = 1, max = 1): Particle => ({ kind: 'choice', items, min, max });
const any = (ns: 'other' | 'any', target: string, process: 'strict' | 'lax', min = 1, max = 1): Particle => ({ kind: 'any', ns, target, process, min, max });

const complex = (particle: Particle, mixed = false): Content => ({ kind: 'complex', particle, mixed });
const simple = (type: SimpleType): Content => ({ kind: 'simple', type });
const EMPTY: Content = { kind: 'empty' };
const ANY_TYPE: Content = { kind: 'anyType' };
const ABSTRACT: Content = { kind: 'abstract' };

const DECLS = new Map<string, Decl>();
function declare(ns: string, local: string, content: Content, attrs: Decl['attrs'] = {}, extra: Partial<Decl> = {}): void {
    DECLS.set(key(ns, local), { global: true, attrs, content, ...extra });
}
function local(ns: string, name: string, content: Content, attrs: Decl['attrs'] = {}): void {
    DECLS.set(key(ns, name), { global: false, attrs, content });
}

// saml-schema-assertion-2.0.xsd
const nameIdAttrs: Decl['attrs'] = { NameQualifier: { type: 'string' }, SPNameQualifier: { type: 'string' }, Format: { type: 'anyURI' }, SPProvidedID: { type: 'string' } };
const encryptedElement = complex(seq([el(XENC, 'EncryptedData'), many(XENC, 'EncryptedKey')]));
const identifier = (min: number): Particle => choice([el(S, 'BaseID'), el(S, 'NameID'), el(S, 'EncryptedID')], min, 1);
declare(S, 'BaseID', ABSTRACT);
declare(S, 'NameID', simple('string'), nameIdAttrs);
declare(S, 'Issuer', simple('string'), nameIdAttrs);
declare(S, 'EncryptedID', encryptedElement);
declare(S, 'AssertionIDRef', simple('NCName'));
declare(S, 'AssertionURIRef', simple('anyURI'));
declare(
    S,
    'Assertion',
    complex(
        seq([
            el(S, 'Issuer'),
            opt(DS, 'Signature'),
            opt(S, 'Subject'),
            opt(S, 'Conditions'),
            opt(S, 'Advice'),
            choice([el(S, 'Statement'), el(S, 'AuthnStatement'), el(S, 'AuthzDecisionStatement'), el(S, 'AttributeStatement')], 0, Infinity),
        ]),
    ),
    { Version: { type: 'string', required: true }, ID: { type: 'ID', required: true }, IssueInstant: { type: 'dateTime', required: true } },
);
declare(S, 'Subject', complex(choice([seq([identifier(1), many(S, 'SubjectConfirmation')]), many(S, 'SubjectConfirmation', 1)])));
declare(S, 'SubjectConfirmation', complex(seq([identifier(0), opt(S, 'SubjectConfirmationData')])), { Method: { type: 'anyURI', required: true } });
declare(
    S,
    'SubjectConfirmationData',
    complex(seq([any('any', S, 'lax', 0, Infinity)]), true),
    { NotBefore: { type: 'dateTime' }, NotOnOrAfter: { type: 'dateTime' }, Recipient: { type: 'anyURI' }, InResponseTo: { type: 'NCName' }, Address: { type: 'string' } },
    { anyAttribute: S },
);
declare(S, 'Conditions', complex(choice([el(S, 'Condition'), el(S, 'AudienceRestriction'), el(S, 'OneTimeUse'), el(S, 'ProxyRestriction')], 0, Infinity)), {
    NotBefore: { type: 'dateTime' },
    NotOnOrAfter: { type: 'dateTime' },
});
declare(S, 'Condition', ABSTRACT);
declare(S, 'AudienceRestriction', complex(seq([many(S, 'Audience', 1)])));
declare(S, 'Audience', simple('anyURI'));
declare(S, 'OneTimeUse', EMPTY);
declare(S, 'ProxyRestriction', complex(seq([many(S, 'Audience')])), { Count: { type: 'nonNegativeInteger' } });
declare(S, 'Advice', complex(choice([el(S, 'AssertionIDRef'), el(S, 'AssertionURIRef'), el(S, 'Assertion'), el(S, 'EncryptedAssertion'), any('other', S, 'lax')], 0, Infinity)));
declare(S, 'EncryptedAssertion', encryptedElement);
declare(S, 'Statement', ABSTRACT);
declare(S, 'AuthnStatement', complex(seq([opt(S, 'SubjectLocality'), el(S, 'AuthnContext')])), {
    AuthnInstant: { type: 'dateTime', required: true },
    SessionIndex: { type: 'string' },
    SessionNotOnOrAfter: { type: 'dateTime' },
});
declare(S, 'SubjectLocality', EMPTY, { Address: { type: 'string' }, DNSName: { type: 'string' } });
const declOrRef = (min: number): Particle => choice([el(S, 'AuthnContextDecl'), el(S, 'AuthnContextDeclRef')], min, 1);
declare(S, 'AuthnContext', complex(seq([choice([seq([el(S, 'AuthnContextClassRef'), declOrRef(0)]), declOrRef(1)]), many(S, 'AuthenticatingAuthority')])));
declare(S, 'AuthnContextClassRef', simple('anyURI'));
declare(S, 'AuthnContextDeclRef', simple('anyURI'));
declare(S, 'AuthnContextDecl', ANY_TYPE);
declare(S, 'AuthenticatingAuthority', simple('anyURI'));
declare(S, 'AuthzDecisionStatement', complex(seq([many(S, 'Action', 1), opt(S, 'Evidence')])), {
    Resource: { type: 'anyURI', required: true },
    Decision: { type: 'decision', required: true },
});
declare(S, 'Action', simple('string'), { Namespace: { type: 'anyURI', required: true } });
declare(S, 'Evidence', complex(choice([el(S, 'AssertionIDRef'), el(S, 'AssertionURIRef'), el(S, 'Assertion'), el(S, 'EncryptedAssertion')], 1, Infinity)));
declare(S, 'AttributeStatement', complex(choice([el(S, 'Attribute'), el(S, 'EncryptedAttribute')], 1, Infinity)));
declare(S, 'Attribute', complex(seq([many(S, 'AttributeValue')])), { Name: { type: 'string', required: true }, NameFormat: { type: 'anyURI' }, FriendlyName: { type: 'string' } }, { anyAttribute: S });
declare(S, 'AttributeValue', ANY_TYPE, {}, { nillable: true });
declare(S, 'EncryptedAttribute', encryptedElement);

// saml-schema-protocol-2.0.xsd
const statusResponseAttrs: Decl['attrs'] = {
    ID: { type: 'ID', required: true },
    InResponseTo: { type: 'NCName' },
    Version: { type: 'string', required: true },
    IssueInstant: { type: 'dateTime', required: true },
    Destination: { type: 'anyURI' },
    Consent: { type: 'anyURI' },
};
const statusResponse: Particle[] = [opt(S, 'Issuer'), opt(DS, 'Signature'), opt(P, 'Extensions'), el(P, 'Status')];
declare(P, 'Extensions', complex(seq([any('other', P, 'lax', 1, Infinity)])));
declare(P, 'Status', complex(seq([el(P, 'StatusCode'), opt(P, 'StatusMessage'), opt(P, 'StatusDetail')])));
declare(P, 'StatusCode', complex(seq([opt(P, 'StatusCode')])), { Value: { type: 'anyURI', required: true } });
declare(P, 'StatusMessage', simple('string'));
declare(P, 'StatusDetail', complex(seq([any('any', P, 'lax', 0, Infinity)])));
declare(P, 'Response', complex(seq([...statusResponse, choice([el(S, 'Assertion'), el(S, 'EncryptedAssertion')], 0, Infinity)])), statusResponseAttrs);
declare(P, 'LogoutResponse', complex(seq(statusResponse)), statusResponseAttrs);
declare(P, 'LogoutRequest', complex(seq([opt(S, 'Issuer'), opt(DS, 'Signature'), opt(P, 'Extensions'), identifier(1), many(P, 'SessionIndex')])), {
    ID: { type: 'ID', required: true },
    Version: { type: 'string', required: true },
    IssueInstant: { type: 'dateTime', required: true },
    Destination: { type: 'anyURI' },
    Consent: { type: 'anyURI' },
    Reason: { type: 'string' },
    NotOnOrAfter: { type: 'dateTime' },
});
declare(P, 'SessionIndex', simple('string'));

// xmldsig-core-schema.xsd (elementFormDefault qualified: its local elements are in its namespace)
const algorithm: Decl['attrs'] = { Algorithm: { type: 'anyURI', required: true } };
const id: Decl['attrs'] = { Id: { type: 'ID' } };
declare(DS, 'Signature', complex(seq([el(DS, 'SignedInfo'), el(DS, 'SignatureValue'), opt(DS, 'KeyInfo'), many(DS, 'Object')])), id);
declare(DS, 'SignatureValue', simple('base64Binary'), id);
declare(DS, 'SignedInfo', complex(seq([el(DS, 'CanonicalizationMethod'), el(DS, 'SignatureMethod'), many(DS, 'Reference', 1)])), id);
declare(DS, 'CanonicalizationMethod', complex(seq([any('any', DS, 'strict', 0, Infinity)]), true), algorithm);
declare(DS, 'SignatureMethod', complex(seq([opt(DS, 'HMACOutputLength'), any('other', DS, 'strict', 0, Infinity)]), true), algorithm);
local(DS, 'HMACOutputLength', simple('integer'));
declare(DS, 'Reference', complex(seq([opt(DS, 'Transforms'), el(DS, 'DigestMethod'), el(DS, 'DigestValue')])), { ...id, URI: { type: 'anyURI' }, Type: { type: 'anyURI' } });
declare(DS, 'Transforms', complex(seq([many(DS, 'Transform', 1)])));
declare(DS, 'Transform', complex(choice([any('other', DS, 'lax'), el(DS, 'XPath')], 0, Infinity), true), algorithm);
local(DS, 'XPath', simple('string'));
declare(DS, 'DigestMethod', complex(seq([any('other', DS, 'lax', 0, Infinity)]), true), algorithm);
declare(DS, 'DigestValue', simple('base64Binary'));
declare(
    DS,
    'KeyInfo',
    complex(
        choice(
            [el(DS, 'KeyName'), el(DS, 'KeyValue'), el(DS, 'RetrievalMethod'), el(DS, 'X509Data'), el(DS, 'PGPData'), el(DS, 'SPKIData'), el(DS, 'MgmtData'), any('other', DS, 'lax')],
            1,
            Infinity,
        ),
        true,
    ),
    id,
);
declare(DS, 'KeyName', simple('string'));
declare(DS, 'MgmtData', simple('string'));
declare(DS, 'KeyValue', ANY_TYPE);
declare(DS, 'RetrievalMethod', ANY_TYPE);
declare(DS, 'PGPData', ANY_TYPE);
declare(DS, 'SPKIData', ANY_TYPE);
declare(DS, 'Object', ANY_TYPE);
declare(DS, 'Manifest', ANY_TYPE);
declare(DS, 'SignatureProperties', ANY_TYPE);
declare(DS, 'SignatureProperty', ANY_TYPE);
declare(DS, 'DSAKeyValue', ANY_TYPE);
declare(DS, 'RSAKeyValue', ANY_TYPE);
declare(
    DS,
    'X509Data',
    complex(
        seq(
            [choice([el(DS, 'X509IssuerSerial'), el(DS, 'X509SKI'), el(DS, 'X509SubjectName'), el(DS, 'X509Certificate'), el(DS, 'X509CRL'), any('other', DS, 'lax')])],
            1,
            Infinity,
        ),
    ),
);
local(DS, 'X509IssuerSerial', complex(seq([el(DS, 'X509IssuerName'), el(DS, 'X509SerialNumber')])));
local(DS, 'X509IssuerName', simple('string'));
local(DS, 'X509SerialNumber', simple('string'));
local(DS, 'X509SKI', simple('base64Binary'));
local(DS, 'X509SubjectName', simple('string'));
local(DS, 'X509Certificate', simple('base64Binary'));
local(DS, 'X509CRL', simple('base64Binary'));

// xenc-schema.xsd (elementFormDefault qualified)
const encryptedType: Particle[] = [opt(XENC, 'EncryptionMethod'), opt(DS, 'KeyInfo'), el(XENC, 'CipherData'), opt(XENC, 'EncryptionProperties')];
const encryptedAttrs: Decl['attrs'] = { ...id, Type: { type: 'anyURI' }, MimeType: { type: 'string' }, Encoding: { type: 'anyURI' } };
declare(XENC, 'EncryptedData', complex(seq(encryptedType)), encryptedAttrs);
declare(XENC, 'EncryptedKey', complex(seq([...encryptedType, opt(XENC, 'ReferenceList'), opt(XENC, 'CarriedKeyName')])), { ...encryptedAttrs, Recipient: { type: 'string' } });
local(XENC, 'EncryptionMethod', complex(seq([opt(XENC, 'KeySize'), opt(XENC, 'OAEPparams'), any('other', XENC, 'strict', 0, Infinity)]), true), algorithm);
local(XENC, 'KeySize', simple('integer'));
local(XENC, 'OAEPparams', simple('base64Binary'));
local(XENC, 'CarriedKeyName', simple('string'));
declare(XENC, 'CipherData', complex(choice([el(XENC, 'CipherValue'), el(XENC, 'CipherReference')])));
local(XENC, 'CipherValue', simple('base64Binary'));
declare(XENC, 'CipherReference', ANY_TYPE);
declare(XENC, 'ReferenceList', ANY_TYPE);
declare(XENC, 'EncryptionProperties', ANY_TYPE);
declare(XENC, 'EncryptionProperty', ANY_TYPE);
declare(XENC, 'AgreementMethod', ANY_TYPE);

// XML 1.0 (fifth edition) NameStartChar / NameChar, without the colon.
const NAME_START = 'A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}';
const NCNAME = new RegExp(`^[${NAME_START}][${NAME_START}\\-.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040]*$`, 'u');
const DATE_TIME = /^-?(\d{4,})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|([+-])(\d{2}):(\d{2}))?$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const collapse = (value: string): string => value.replace(/[\t\n\r ]+/g, ' ').trim();

function validDateTime(value: string): boolean {
    const m = DATE_TIME.exec(value);
    if (m === null) return false;
    const [year, month, day, hour, minute, second] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number);
    if (year === 0) return false;
    if (month < 1 || month > 12) return false;
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
    if (day < 1 || day > days) return false;
    const midnight = hour === 24 && minute === 0 && second === 0 && (m[7] === undefined || /^\.0+$/.test(m[7]));
    if ((hour > 23 && !midnight) || minute > 59 || second > 59) return false;
    if (m[9] !== undefined && (Number(m[10]) > 14 || Number(m[11]) > 59 || (Number(m[10]) === 14 && Number(m[11]) !== 0))) return false;
    return true;
}

function validSimple(type: SimpleType, raw: string): boolean {
    switch (type) {
        case 'string':
            return true;
        case 'anyURI':
            return true;
        case 'ID':
        case 'NCName':
            return NCNAME.test(collapse(raw));
        case 'dateTime':
            return validDateTime(collapse(raw));
        case 'base64Binary':
            return BASE64.test(raw.replace(/[\t\n\r ]+/g, ''));
        case 'integer':
            return /^[+-]?\d+$/.test(collapse(raw));
        case 'nonNegativeInteger':
            return /^(\+?\d+|-0+)$/.test(collapse(raw));
        case 'decision':
            return ['Permit', 'Deny', 'Indeterminate'].includes(collapse(raw));
    }
}

/** The XML Schema built-in simple types an xsi:type may name, with their lexical check (the rest pass as strings). */
const XS_TYPES: Record<string, (value: string) => boolean> = {
    boolean: (v) => ['true', 'false', '1', '0'].includes(collapse(v)),
    integer: (v) => /^[+-]?\d+$/.test(collapse(v)),
    int: (v) => /^[+-]?\d+$/.test(collapse(v)),
    long: (v) => /^[+-]?\d+$/.test(collapse(v)),
    short: (v) => /^[+-]?\d+$/.test(collapse(v)),
    nonNegativeInteger: (v) => /^(\+?\d+|-0+)$/.test(collapse(v)),
    positiveInteger: (v) => /^\+?0*[1-9]\d*$/.test(collapse(v)),
    decimal: (v) => /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(collapse(v)),
    dateTime: (v) => validDateTime(collapse(v)),
    base64Binary: (v) => BASE64.test(v.replace(/[\t\n\r ]+/g, '')),
    hexBinary: (v) => /^([0-9a-fA-F]{2})*$/.test(collapse(v)),
};
const XS_SIMPLE = new Set([
    'string', 'normalizedString', 'token', 'language', 'Name', 'NCName', 'NMTOKEN', 'anyURI', 'QName', 'ID', 'IDREF', 'ENTITY',
    'float', 'double', 'date', 'time', 'duration', 'gYear', 'gYearMonth', 'gMonth', 'gMonthDay', 'gDay', 'byte', 'unsignedLong',
    'unsignedInt', 'unsignedShort', 'unsignedByte', 'nonPositiveInteger', 'negativeInteger', 'anySimpleType',
    ...Object.keys(XS_TYPES),
]);

class Validation {
    private readonly ids = new Set<string>();
    ok = true;

    constructor(private readonly ignore: (element: Element) => boolean) {}

    fail(): false {
        this.ok = false;
        return false;
    }

    element(element: Element, decl: Decl): void {
        if (!this.ok) return;
        this.attributes(element, decl);
        const nil = element.getAttributeNS(XSI, 'nil');
        if (element.hasAttributeNS(XSI, 'nil') && ['true', '1'].includes(collapse(nil ?? ''))) {
            if (!decl.nillable || elementChildren(element, this.ignore).length > 0 || text(element).length > 0) this.fail();
            return;
        }
        const content = decl.content;
        switch (content.kind) {
            case 'abstract':
                this.fail();
                return;
            case 'anyType':
                this.xsiType(element);
                return;
            case 'empty':
                if (elementChildren(element, this.ignore).length > 0 || text(element).trim() !== '') this.fail();
                return;
            case 'simple':
                if (elementChildren(element, this.ignore).length > 0 || !validSimple(content.type, text(element))) this.fail();
                return;
            case 'complex': {
                if (!content.mixed && text(element).trim() !== '') {
                    this.fail();
                    return;
                }
                const children = elementChildren(element, this.ignore);
                const assigned: (Decl | null)[] = new Array<Decl | null>(children.length).fill(null);
                if (repeat(content.particle, children, 0, assigned) !== children.length) {
                    this.fail();
                    return;
                }
                children.forEach((child, i) => {
                    const childDecl = assigned[i];
                    if (childDecl !== null) this.element(child, childDecl);
                });
                return;
            }
        }
    }

    private attributes(element: Element, decl: Decl): void {
        const attributes = element.attributes;
        const seen = new Set<string>();
        for (let i = 0; i < attributes.length; i++) {
            const attr = attributes.item(i);
            if (attr === null) continue;
            const ns = attr.namespaceURI ?? null;
            if (ns === XMLNS || attr.name === 'xmlns' || attr.name.startsWith('xmlns:')) continue;
            if (ns === XSI) {
                if (!['type', 'nil', 'schemaLocation', 'noNamespaceSchemaLocation'].includes(attr.localName ?? '')) this.fail();
                continue;
            }
            if (ns === null || ns === '') {
                const declared = decl.attrs[attr.name];
                if (declared === undefined || !validSimple(declared.type, attr.value)) {
                    this.fail();
                    continue;
                }
                if (declared.type === 'ID') {
                    const value = collapse(attr.value);
                    if (this.ids.has(value)) this.fail();
                    this.ids.add(value);
                }
                seen.add(attr.name);
                continue;
            }
            if (decl.content.kind === 'anyType') continue;
            if (decl.anyAttribute === undefined || ns === decl.anyAttribute) this.fail();
        }
        for (const [name, declared] of Object.entries(decl.attrs)) {
            if (declared.required && !seen.has(name)) this.fail();
        }
    }

    /** xsi:type on an element of type anyType: an XML Schema simple type takes text only, of that type. */
    private xsiType(element: Element): void {
        if (!element.hasAttributeNS(XSI, 'type')) return;
        const qname = collapse(element.getAttributeNS(XSI, 'type') ?? '');
        const colon = qname.indexOf(':');
        const prefix = colon === -1 ? null : qname.slice(0, colon);
        const name = colon === -1 ? qname : qname.slice(colon + 1);
        const ns = element.lookupNamespaceURI(prefix);
        if (prefix !== null && (ns === null || ns === undefined || ns === '')) {
            this.fail();
            return;
        }
        if (ns !== XS) return;
        if (name === 'anyType') return;
        if (!XS_SIMPLE.has(name)) {
            this.fail();
            return;
        }
        if (elementChildren(element, this.ignore).length > 0) {
            this.fail();
            return;
        }
        const check = XS_TYPES[name];
        if (check !== undefined && !check(text(element))) this.fail();
    }
}

function elementChildren(element: Element, ignore: (element: Element) => boolean): Element[] {
    const out: Element[] = [];
    for (let node = element.firstChild; node !== null; node = node.nextSibling) {
        if (node.nodeType === 1 && !ignore(node as Element)) out.push(node as Element);
    }
    return out;
}

/** The element's own character data (text and CDATA children; comments and PIs don't count). */
function text(element: Element): string {
    let out = '';
    for (let node = element.firstChild; node !== null; node = node.nextSibling) {
        if (node.nodeType === 3 || node.nodeType === 4) out += node.nodeValue ?? '';
    }
    return out;
}

const nameOf = (element: Element): string => key(element.namespaceURI ?? '', element.localName ?? element.nodeName);

/** Greedy matching is exact for these content models: XML Schema requires them to be deterministic (Unique Particle Attribution). */
function repeat(particle: Particle, children: Element[], pos: number, assigned: (Decl | null)[]): number {
    let cur = pos;
    let count = 0;
    while (count < particle.max) {
        const next = once(particle, children, cur, assigned);
        if (next === -1) break;
        count++;
        if (next === cur) {
            count = Math.max(count, particle.min);
            break;
        }
        cur = next;
    }
    return count >= particle.min ? cur : -1;
}

function once(particle: Particle, children: Element[], pos: number, assigned: (Decl | null)[]): number {
    switch (particle.kind) {
        case 'el': {
            const child = children[pos];
            if (child === undefined || nameOf(child) !== particle.name) return -1;
            assigned[pos] = DECLS.get(particle.name) ?? { global: false, attrs: {}, content: ANY_TYPE };
            return pos + 1;
        }
        case 'any': {
            const child = children[pos];
            if (child === undefined) return -1;
            const ns = child.namespaceURI ?? '';
            if (particle.ns === 'other' && (ns === '' || ns === particle.target)) return -1;
            const decl = DECLS.get(nameOf(child));
            const known = decl !== undefined && decl.global ? decl : null;
            if (known === null && particle.process === 'strict') return -1;
            assigned[pos] = known;
            return pos + 1;
        }
        case 'seq': {
            let cur = pos;
            for (const item of particle.items) {
                const next = repeat(item, children, cur, assigned);
                if (next === -1) return -1;
                cur = next;
            }
            return cur;
        }
        case 'choice': {
            let empty = false;
            for (const item of particle.items) {
                const next = repeat(item, children, pos, assigned);
                if (next > pos) return next;
                if (next === pos) empty = true;
            }
            return empty ? pos : -1;
        }
    }
}

export const SamlSchema = {
    /**
     * Whether the document is valid against saml-schema-protocol-2.0.xsd. `ignore` leaves elements
     * out as if they weren't there (SamlClient::validSchema drops Keycloak's xenc11 parameters).
     */
    validate(document: Document, ignore: (element: Element) => boolean = () => false): boolean {
        const root = document.documentElement;
        if (root === null || root === undefined) return false;
        const name = nameOf(root);
        const decl = DECLS.get(name);
        if (decl === undefined || !decl.global) return false;
        const validation = new Validation(ignore);
        validation.element(root, decl);
        return validation.ok;
    },
};
