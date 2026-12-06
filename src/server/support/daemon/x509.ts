/**
 * The X.509 pieces the daemon CA needs, built on node:crypto with a small DER
 * encoder so every byte is under control: the issuer is the CA certificate's own
 * subject bytes and a client certificate's subject and key are the CSR's own bytes
 * (a Rust gateway on rustls compares names byte for byte).
 *
 * The certificates match what PHP's openssl_csr_sign writes with the configs in
 * app/Console/Commands/DaemonCa.php and app/Support/DaemonCertificateAuthority.php:
 * version 3, ecdsa-with-SHA256 (sha256 for any key type), only the listed
 * extensions (no subject/authority key identifiers), notBefore now, notAfter now +
 * days. Names made by openssl_csr_new carry openssl.cnf's req defaults after the CN
 * (C=AU, ST=Some-State, O=Internet Widgits Pty Ltd on Debian and Alpine), so
 * phpRequestName() adds them too.
 *
 *   const key = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
 *   const der = buildCertificate({ serial, issuer, subject, publicKey, days, extensions, signingKey });
 *   toPem(der, 'CERTIFICATE');
 */
import { createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import { isIP } from 'node:net';
import { nowMs } from '@/server/laravel/clockState';

// ------------------------------------------------------------------ DER encoding

function length(n: number): Buffer {
    if (n < 0x80) return Buffer.from([n]);
    const bytes: number[] = [];
    while (n > 0) {
        bytes.unshift(n & 0xff);
        n >>= 8;
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export function tlv(tag: number, ...content: Buffer[]): Buffer {
    const body = Buffer.concat(content);
    return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
}

export const seq = (...content: Buffer[]) => tlv(0x30, ...content);
export const set = (...content: Buffer[]) => tlv(0x31, ...content);
export const octetString = (content: Buffer) => tlv(0x04, content);
export const bool = (value: boolean) => tlv(0x01, Buffer.from([value ? 0xff : 0x00]));
export const explicit = (n: number, ...content: Buffer[]) => tlv(0xa0 | n, ...content);
export const utf8String = (s: string) => tlv(0x0c, Buffer.from(s, 'utf8'));
export const printableString = (s: string) => tlv(0x13, Buffer.from(s, 'ascii'));

/** A positive INTEGER from big-endian bytes: minimal, with a 00 pad when the high bit is set. */
export function integer(bytes: Buffer): Buffer {
    let i = 0;
    while (i < bytes.length - 1 && bytes[i] === 0) i++;
    let body = bytes.subarray(i);
    if (body.length === 0) body = Buffer.from([0]);
    if (body[0] & 0x80) body = Buffer.concat([Buffer.from([0]), body]);
    return tlv(0x02, body);
}

export function oid(dotted: string): Buffer {
    const parts = dotted.split('.').map(Number);
    const bytes: number[] = [parts[0] * 40 + parts[1]];
    for (const part of parts.slice(2)) {
        const chunk: number[] = [part & 0x7f];
        let v = Math.floor(part / 128);
        while (v > 0) {
            chunk.unshift((v & 0x7f) | 0x80);
            v = Math.floor(v / 128);
        }
        bytes.push(...chunk);
    }
    return tlv(0x06, Buffer.from(bytes));
}

/** BIT STRING for named bits (keyUsage): minimal, unused trailing bits counted. */
export function namedBits(bits: number[]): Buffer {
    const max = Math.max(...bits);
    const bytes = Buffer.alloc(Math.floor(max / 8) + 1);
    for (const bit of bits) bytes[Math.floor(bit / 8)] |= 0x80 >> bit % 8;
    const last = bytes[bytes.length - 1];
    let unused = 0;
    while (unused < 8 && !(last & (1 << unused))) unused++;
    return tlv(0x03, Buffer.from([unused]), bytes);
}

/** UTCTime until 2049, GeneralizedTime after (RFC 5280). */
export function time(ms: number): Buffer {
    const d = new Date(Math.floor(ms / 1000) * 1000);
    const p = (n: number, w = 2) => String(n).padStart(w, '0');
    const rest = p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + 'Z';
    const year = d.getUTCFullYear();
    if (year >= 1950 && year < 2050) return tlv(0x17, Buffer.from(p(year % 100) + rest, 'ascii'));
    return tlv(0x18, Buffer.from(p(year, 4) + rest, 'ascii'));
}

// ------------------------------------------------------------------ DER decoding

export interface Node {
    tag: number;
    /** The whole element (header + content). */
    raw: Buffer;
    content: Buffer;
}

export function read(buf: Buffer, offset = 0): Node & { end: number } {
    if (offset + 2 > buf.length) throw new Error('DER: truncated');
    const tag = buf[offset];
    let len = buf[offset + 1];
    let header = 2;
    if (len & 0x80) {
        const n = len & 0x7f;
        if (n === 0 || n > 4 || offset + 2 + n > buf.length) throw new Error('DER: bad length');
        len = 0;
        for (let i = 0; i < n; i++) len = len * 256 + buf[offset + 2 + i];
        header += n;
    }
    const end = offset + header + len;
    if (end > buf.length) throw new Error('DER: truncated');
    return { tag, raw: buf.subarray(offset, end), content: buf.subarray(offset + header, end), end };
}

export function children(node: Node): Node[] {
    const out: Node[] = [];
    let offset = 0;
    while (offset < node.content.length) {
        const child = read(node.content, offset);
        out.push(child);
        offset = child.end;
    }
    return out;
}

export function decodeOid(node: Node): string {
    const b = node.content;
    const parts = [Math.floor(b[0] / 40), b[0] % 40];
    let v = 0;
    for (const byte of b.subarray(1)) {
        v = v * 128 + (byte & 0x7f);
        if (!(byte & 0x80)) {
            parts.push(v);
            v = 0;
        }
    }
    return parts.join('.');
}

// ------------------------------------------------------------------ PEM

export function toPem(der: Buffer, label: string): string {
    const b64 = der.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '');
    return `-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----\n`;
}

/** The DER of the first PEM block with that label, or null. */
export function fromPem(pem: string, label: string): Buffer | null {
    const m = new RegExp(`-----BEGIN ${label}-----([A-Za-z0-9+/=\\s]+?)-----END ${label}-----`).exec(pem);
    if (!m) return null;
    const der = Buffer.from(m[1].replace(/\s+/g, ''), 'base64');
    return der.length > 0 ? der : null;
}

// ------------------------------------------------------------------ names

export const OID = {
    commonName: '2.5.4.3',
    countryName: '2.5.4.6',
    stateOrProvinceName: '2.5.4.8',
    organizationName: '2.5.4.10',
    basicConstraints: '2.5.29.19',
    keyUsage: '2.5.29.15',
    extKeyUsage: '2.5.29.37',
    subjectAltName: '2.5.29.17',
    serverAuth: '1.3.6.1.5.5.7.3.1',
    clientAuth: '1.3.6.1.5.5.7.3.2',
    ecdsaWithSha256: '1.2.840.10045.4.3.2',
    ecdsaWithSha384: '1.2.840.10045.4.3.3',
    ecdsaWithSha512: '1.2.840.10045.4.3.4',
    sha1WithRsa: '1.2.840.113549.1.1.5',
    sha256WithRsa: '1.2.840.113549.1.1.11',
    sha384WithRsa: '1.2.840.113549.1.1.12',
    sha512WithRsa: '1.2.840.113549.1.1.13',
    ed25519: '1.3.101.112',
    ed448: '1.3.101.113',
} as const;

const rdn = (type: string, value: Buffer) => set(seq(oid(type), value));

/**
 * The subject openssl_csr_new(['commonName' => $cn]) builds with the stock openssl.cnf:
 * the CN, then the [req_distinguished_name] defaults (countryName PrintableString,
 * the rest UTF8String).
 */
export function phpRequestName(commonName: string): Buffer {
    return seq(
        rdn(OID.commonName, utf8String(commonName)),
        rdn(OID.countryName, printableString('AU')),
        rdn(OID.stateOrProvinceName, utf8String('Some-State')),
        rdn(OID.organizationName, utf8String('Internet Widgits Pty Ltd')),
    );
}

/** A name with only a CN (what `openssl req -subj /CN=...` makes). */
export function commonNameOnly(commonName: string): Buffer {
    return seq(rdn(OID.commonName, utf8String(commonName)));
}

// ------------------------------------------------------------------ extensions

export function extension(id: string, critical: boolean, value: Buffer): Buffer {
    return critical ? seq(oid(id), bool(true), octetString(value)) : seq(oid(id), octetString(value));
}

export const basicConstraints = (ca: boolean) => extension(OID.basicConstraints, true, ca ? seq(bool(true)) : seq());
export const KEY_USAGE = { digitalSignature: 0, keyCertSign: 5, cRLSign: 6 } as const;
export const keyUsage = (...bits: number[]) => extension(OID.keyUsage, true, namedBits(bits));
export const extendedKeyUsage = (...purposes: string[]) => extension(OID.extKeyUsage, false, seq(...purposes.map(oid)));
export const subjectAltNameDns = (...names: string[]) => extension(OID.subjectAltName, false, seq(...names.map((n) => tlv(0x82, Buffer.from(n, 'ascii')))));
export const subjectAltNameIp = (...addresses: string[]) => extension(OID.subjectAltName, false, seq(...addresses.map((a) => tlv(0x87, ipAddressBytes(a)))));

/** filter_var($host, FILTER_VALIDATE_IP): an IPv4 or IPv6 address (no zone). */
export function isIpAddress(host: string): boolean {
    return isIP(host) !== 0 && !host.includes('%');
}

/** An address's bytes, as an iPAddress entry holds them: 4 for IPv4, 16 for IPv6. */
export function ipAddressBytes(address: string): Buffer {
    if (!isIpAddress(address)) throw new Error(`Not an IP address: ${address}`);
    if (isIP(address) === 4) return Buffer.from(address.split('.').map(Number));

    // A dotted IPv4 tail (::ffff:192.0.2.1) is the last two groups.
    let text = address;
    const tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
    if (tail) {
        const [a, b, c, d] = tail.slice(1).map(Number);
        text = text.slice(0, tail.index) + ((a << 8) | b).toString(16) + ':' + ((c << 8) | d).toString(16);
    }
    const [head, rest] = text.split('::');
    const before = head === '' ? [] : head.split(':');
    const after = rest === undefined || rest === '' ? [] : rest.split(':');
    const groups = rest === undefined ? before : [...before, ...Array<string>(8 - before.length - after.length).fill('0'), ...after];
    const out = Buffer.alloc(16);
    groups.forEach((group, i) => out.writeUInt16BE(parseInt(group, 16), i * 2));

    return out;
}

// ------------------------------------------------------------------ signing

/** AlgorithmIdentifier and node digest for signing with this key (PHP: digest_alg sha256). */
function signatureAlgorithm(key: KeyObject): { identifier: Buffer; digest: string | null } {
    switch (key.asymmetricKeyType) {
        case 'ec':
            return { identifier: seq(oid(OID.ecdsaWithSha256)), digest: 'sha256' };
        case 'rsa':
            return { identifier: seq(oid(OID.sha256WithRsa), tlv(0x05)), digest: 'sha256' };
        case 'ed25519':
            return { identifier: seq(oid(OID.ed25519)), digest: null };
        default:
            throw new Error(`Unsupported CA key type ${key.asymmetricKeyType}.`);
    }
}

export interface CertificateParams {
    /** The serial as big-endian bytes (encoded minimal and positive). */
    serial: Buffer;
    /** Issuer Name DER (the CA certificate's subject bytes; the subject for self-signed). */
    issuer: Buffer;
    /** Subject Name DER. */
    subject: Buffer;
    /** SubjectPublicKeyInfo DER. */
    publicKey: Buffer;
    days: number;
    extensions: Buffer[];
    signingKey: KeyObject;
}

/** A signed v3 certificate, DER. */
export function buildCertificate(params: CertificateParams): Buffer {
    const { identifier, digest } = signatureAlgorithm(params.signingKey);
    const start = nowMs();
    const tbs = seq(
        explicit(0, integer(Buffer.from([2]))),
        integer(params.serial),
        identifier,
        params.issuer,
        seq(time(start), time(start + params.days * 86400 * 1000)),
        params.subject,
        params.publicKey,
        explicit(3, seq(...params.extensions)),
    );
    const signature = sign(digest, tbs, params.signingKey);
    return seq(tbs, identifier, tlv(0x03, Buffer.from([0]), signature));
}

/** A PKCS#10 request (used by tests and tools to act as a daemon). */
export function buildCsr(subject: Buffer, key: KeyObject, publicKey: KeyObject): Buffer {
    const { identifier, digest } = signatureAlgorithm(key);
    const info = seq(integer(Buffer.from([0])), subject, publicKey.export({ type: 'spki', format: 'der' }), tlv(0xa0));
    return seq(info, identifier, tlv(0x03, Buffer.from([0]), sign(digest, info, key)));
}

// ------------------------------------------------------------------ parsing

export interface ParsedCsr {
    subject: Buffer;
    publicKey: Buffer;
    /** Whether the request's self-signature checks out with its own key (X509_REQ_verify). */
    verified: boolean;
}

const VERIFY_DIGESTS: Record<string, string | null> = {
    [OID.ecdsaWithSha256]: 'sha256',
    [OID.ecdsaWithSha384]: 'sha384',
    [OID.ecdsaWithSha512]: 'sha512',
    [OID.sha1WithRsa]: 'sha1',
    [OID.sha256WithRsa]: 'sha256',
    [OID.sha384WithRsa]: 'sha384',
    [OID.sha512WithRsa]: 'sha512',
    [OID.ed25519]: null,
    [OID.ed448]: null,
};

/** Parse a CSR's DER; throws when it isn't one or its key can't be read. */
export function parseCsr(der: Buffer): ParsedCsr {
    const root = read(der);
    if (root.tag !== 0x30 || root.end !== der.length) throw new Error('Not a certificate request.');
    const [info, algorithm, signature] = children(root);
    if (!info || info.tag !== 0x30 || !algorithm || algorithm.tag !== 0x30 || !signature || signature.tag !== 0x03) throw new Error('Not a certificate request.');
    const parts = children(info);
    if (parts.length < 3 || parts[0].tag !== 0x02 || parts[1].tag !== 0x30 || parts[2].tag !== 0x30) throw new Error('Not a certificate request.');
    const publicKey = createPublicKey({ key: parts[2].raw, format: 'der', type: 'spki' });
    const algorithmOid = decodeOid(children(algorithm)[0]);
    let verified = false;
    if (algorithmOid in VERIFY_DIGESTS && signature.content[0] === 0) {
        try {
            verified = verify(VERIFY_DIGESTS[algorithmOid], info.raw, publicKey, signature.content.subarray(1));
        } catch {
            verified = false;
        }
    }
    return { subject: parts[1].raw, publicKey: parts[2].raw, verified };
}

/** The subject Name DER of a certificate. */
export function certificateSubject(der: Buffer): Buffer {
    const tbs = children(read(der))[0];
    const fields = children(tbs);
    const offset = fields[0].tag === 0xa0 ? 1 : 0;
    return fields[offset + 4].raw;
}

/** The issuer Name DER of a certificate. */
export function certificateIssuer(der: Buffer): Buffer {
    const tbs = children(read(der))[0];
    const fields = children(tbs);
    const offset = fields[0].tag === 0xa0 ? 1 : 0;
    return fields[offset + 2].raw;
}
