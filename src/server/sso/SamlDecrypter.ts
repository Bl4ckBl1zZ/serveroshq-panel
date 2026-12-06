/**
 * App\Sso\SamlDecrypter (app/Sso/SamlDecrypter.php): opens an xenc:EncryptedData (an encrypted
 * assertion or NameID). Content encryption must be AES-GCM and the content key must be wrapped
 * with RSA-OAEP (any listed digest and MGF1 hash). Every key the connection holds is tried. A key
 * that doesn't unwrap to a content key of the right length is replaced by random bytes, so whichever
 * step fails, the error and the work done are the same: no padding oracle.
 *
 * phpseclib's OAEP with separate digest and MGF hashes is decoded here (RFC 8017 7.1.2) on top of a
 * raw RSA decryption; node:crypto's own OAEP is used when the two hashes are the same. Unlike
 * xmlseclibs, the GCM tag must be the full 16 bytes.
 */
import crypto from 'node:crypto';
import { childElement, createDocument, Constants, base64DecodeLoose, base64DecodeStrict, loadXML, query, XMLSecurityKey } from './SamlToolkit';
import { SsoException } from './SsoException';

const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;

/** EME-OAEP decoding with its own digest and MGF1 hash; null when the padding is wrong. */
function oaepDecode(encoded: Buffer, hash: string, mgfHash: string): Buffer | null {
    const hLen = crypto.createHash(hash).digest().length;
    const k = encoded.length;
    if (k < 2 * hLen + 2) return null;
    const mgf1 = (seed: Buffer, length: number): Buffer => {
        const chunks: Buffer[] = [];
        for (let counter = 0, total = 0; total < length; counter++) {
            const c = Buffer.alloc(4);
            c.writeUInt32BE(counter);
            const block = crypto.createHash(mgfHash).update(seed).update(c).digest();
            chunks.push(block);
            total += block.length;
        }
        return Buffer.concat(chunks).subarray(0, length);
    };
    const xor = (a: Buffer, b: Buffer): Buffer => Buffer.from(a.map((byte, i) => byte ^ b[i]));

    const maskedSeed = encoded.subarray(1, 1 + hLen);
    const maskedDb = encoded.subarray(1 + hLen);
    const seed = xor(maskedSeed, mgf1(maskedDb, hLen));
    const db = xor(maskedDb, mgf1(seed, k - hLen - 1));
    const lHash = crypto.createHash(hash).digest();

    let bad = encoded[0] | (crypto.timingSafeEqual(db.subarray(0, hLen), lHash) ? 0 : 1);
    let separator = -1;
    for (let i = hLen; i < db.length; i++) {
        if (separator === -1 && db[i] === 0x01) separator = i;
        else if (separator === -1 && db[i] !== 0x00) bad |= 1;
    }
    if (separator === -1) bad |= 1;
    return bad === 0 ? db.subarray(separator + 1) : null;
}

export class SamlDecrypter {
    static phpClass = 'App\\Sso\\SamlDecrypter';

    static readonly DATA_ALGORITHMS: Readonly<Record<string, number>> = {
        [XMLSecurityKey.AES128_GCM]: 16,
        [XMLSecurityKey.AES256_GCM]: 32,
    };

    static readonly FAILED = 'The encrypted sign-in from your identity provider couldn’t be opened. Check that it encrypts with AES-GCM to ServerOS’s current encryption certificate.';

    static readonly FAILED_DETAIL = 'The encrypted assertion couldn’t be decrypted or read.';

    private static readonly DSIG = Constants.NS_DS;

    private static readonly XENC11 = Constants.NS_XENC11;

    private static readonly DIGESTS: Readonly<Record<string, string>> = {
        'http://www.w3.org/2000/09/xmldsig#sha1': 'sha1',
        'http://www.w3.org/2001/04/xmlenc#sha256': 'sha256',
        'http://www.w3.org/2001/04/xmldsig-more#sha384': 'sha384',
        'http://www.w3.org/2001/04/xmlenc#sha512': 'sha512',
    };

    private static readonly MGFS: Readonly<Record<string, string>> = {
        'http://www.w3.org/2009/xmlenc11#mgf1sha1': 'sha1',
        'http://www.w3.org/2009/xmlenc11#mgf1sha224': 'sha224',
        'http://www.w3.org/2009/xmlenc11#mgf1sha256': 'sha256',
        'http://www.w3.org/2009/xmlenc11#mgf1sha384': 'sha384',
        'http://www.w3.org/2009/xmlenc11#mgf1sha512': 'sha512',
    };

    /** The decrypted element, as the root of a document of its own. */
    static decrypt(encryptedData: Element, privateKeys: readonly string[]): Element {
        const dataAlgorithm = SamlDecrypter.childAlgorithm(encryptedData, 'EncryptionMethod');
        if (dataAlgorithm === null || SamlDecrypter.DATA_ALGORITHMS[dataAlgorithm] === undefined) {
            throw new SsoException(
                'Your identity provider encrypted the sign-in in a way ServerOS doesn’t accept. Use AES-256-GCM (or AES-128-GCM).',
                'Content encryption ' + (dataAlgorithm ?? 'missing') + ' isn’t supported.',
            );
        }
        const encryptedKey = SamlDecrypter.encryptedKey(encryptedData);
        if (encryptedKey === null) {
            throw SamlDecrypter.failed();
        }
        const [hash, mgfHash] = SamlDecrypter.keyTransport(encryptedKey);
        const wrapped = SamlDecrypter.cipherValue(encryptedKey);
        const length = SamlDecrypter.DATA_ALGORITHMS[dataAlgorithm];

        let contentKey: Buffer | null = null;
        for (const pem of privateKeys) {
            let candidate: Buffer | null;
            try {
                const key = crypto.createPrivateKey(pem);
                if (key.asymmetricKeyType !== 'rsa') continue;
                candidate =
                    hash === mgfHash
                        ? crypto.privateDecrypt({ key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: hash }, wrapped)
                        : oaepDecode(crypto.privateDecrypt({ key, padding: crypto.constants.RSA_NO_PADDING }, wrapped), hash, mgfHash);
            } catch {
                continue;
            }
            if (candidate !== null && candidate.length === length) {
                contentKey = candidate;
                break;
            }
        }
        contentKey ??= crypto.randomBytes(length);

        let plain: string;
        try {
            const value = query(encryptedData, './xenc:CipherData/xenc:CipherValue')[0];
            if (value === undefined) throw new Error('Cannot locate encrypted data');
            const data = base64DecodeLoose(value.textContent ?? '');
            if (data.length < GCM_IV_BYTES + GCM_TAG_BYTES) throw new Error('Failure decrypting Data');
            const decipher = crypto.createDecipheriv(length === 32 ? 'aes-256-gcm' : 'aes-128-gcm', contentKey, data.subarray(0, GCM_IV_BYTES), { authTagLength: GCM_TAG_BYTES });
            decipher.setAuthTag(data.subarray(data.length - GCM_TAG_BYTES));
            plain = Buffer.concat([decipher.update(data.subarray(GCM_IV_BYTES, data.length - GCM_TAG_BYTES)), decipher.final()]).toString('utf8');
        } catch {
            throw SamlDecrypter.failed();
        }
        if (plain === '') {
            throw SamlDecrypter.failed();
        }

        const wrapper = `<root xmlns:saml="${Constants.NS_SAML}" xmlns:saml2="${Constants.NS_SAML}" xmlns:xsi="${Constants.NS_XSI}" xmlns:xs="${Constants.NS_XS}">${plain}</root>`;
        let doc: Document | false;
        try {
            doc = loadXML(wrapper);
        } catch {
            throw SamlDecrypter.failed();
        }
        let element: Node | null = doc === false ? null : doc.documentElement.firstChild;
        while (element !== null && element.nodeType !== 1) {
            element = element.nextSibling;
        }
        if (element === null) {
            throw SamlDecrypter.failed();
        }
        const out = createDocument();
        out.appendChild(out.importNode(element, true));
        const root = out.documentElement;
        if (root === null) {
            throw SamlDecrypter.failed();
        }

        return root;
    }

    static failed(): SsoException {
        return new SsoException(SamlDecrypter.FAILED, SamlDecrypter.FAILED_DETAIL);
    }

    private static encryptedKey(encryptedData: Element): Element | null {
        const inside = query(encryptedData, './ds:KeyInfo/xenc:EncryptedKey')[0];
        if (inside !== undefined) {
            return inside;
        }
        const parent = encryptedData.parentNode;
        if (parent !== null && parent.nodeType === 1) {
            const sibling = query(parent, './xenc:EncryptedKey')[0];
            if (sibling !== undefined) {
                return sibling;
            }
        }

        return null;
    }

    private static keyTransport(encryptedKey: Element): [string, string] {
        const method = childElement(encryptedKey, Constants.NS_XENC, 'EncryptionMethod');
        const algorithm = method?.getAttribute('Algorithm') ?? null;
        if (method === null || (algorithm !== XMLSecurityKey.RSA_OAEP_MGF1P && algorithm !== XMLSecurityKey.RSA_OAEP)) {
            throw new SsoException(
                'Your identity provider wraps the encryption key in a way ServerOS doesn’t accept. Use RSA-OAEP.',
                'Key transport ' + (algorithm || 'missing') + ' isn’t supported' + (algorithm === XMLSecurityKey.RSA_1_5 ? ' (RSA 1.5 is open to padding-oracle attacks)' : '') + '.',
            );
        }

        const digest = SamlDecrypter.descendant(method, SamlDecrypter.DSIG, 'DigestMethod');
        const digestUri = digest !== null ? (digest.getAttribute('Algorithm') ?? '') : 'http://www.w3.org/2000/09/xmldsig#sha1';
        const hash = SamlDecrypter.DIGESTS[digestUri];
        if (hash === undefined) {
            throw new SsoException('Your identity provider wraps the encryption key with a digest ServerOS doesn’t know.', 'OAEP digest ' + digestUri + '.');
        }

        let mgfHash = 'sha1';
        if (algorithm === XMLSecurityKey.RSA_OAEP) {
            const mgf = SamlDecrypter.descendant(method, SamlDecrypter.XENC11, 'MGF');
            if (mgf !== null) {
                const named = SamlDecrypter.MGFS[mgf.getAttribute('Algorithm') ?? ''];
                if (named === undefined) {
                    throw new SsoException('Your identity provider wraps the encryption key with a mask ServerOS doesn’t know.', 'MGF ' + (mgf.getAttribute('Algorithm') ?? '') + '.');
                }
                mgfHash = named;
            }
        }

        return [hash, mgfHash];
    }

    private static cipherValue(encryptedKey: Element): Buffer {
        const data = childElement(encryptedKey, Constants.NS_XENC, 'CipherData');
        const value = data !== null ? childElement(data, Constants.NS_XENC, 'CipherValue') : null;
        const raw = value !== null ? base64DecodeStrict((value.textContent ?? '').replace(/\s+/g, '')) : null;
        if (raw === null || raw.length === 0) {
            throw SamlDecrypter.failed();
        }

        return raw;
    }

    private static childAlgorithm(element: Element, name: string): string | null {
        const child = childElement(element, Constants.NS_XENC, name);

        return child?.getAttribute('Algorithm') || null;
    }

    /** getElementsByTagNameNS($namespace, $name)->item(0). */
    private static descendant(element: Element, namespace: string, name: string): Element | null {
        for (let node = element.firstChild; node !== null; node = node.nextSibling) {
            if (node.nodeType !== 1) continue;
            const child = node as Element;
            if ((child.namespaceURI ?? null) === namespace && child.localName === name) return child;
            const found = SamlDecrypter.descendant(child, namespace, name);
            if (found !== null) return found;
        }

        return null;
    }
}
