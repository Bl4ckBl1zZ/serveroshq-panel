/**
 * App\Support\Integrations\Discord\DiscordSignature: Discord signs every interaction with
 * the application's Ed25519 key: X-Signature-Ed25519 over X-Signature-Timestamp followed
 * by the raw body, checked against the app's public key (sodium_crypto_sign_verify_detached).
 */
import { createPublicKey, verify } from 'node:crypto';

/** The DER prefix of an Ed25519 SubjectPublicKeyInfo, before the raw 32-byte key. */
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');

export class DiscordSignature {
    static valid(publicKey: string, signature: unknown, timestamp: unknown, body: string | Buffer): boolean {
        if (typeof signature !== 'string' || typeof timestamp !== 'string' || timestamp === '' || !/^[0-9a-f]{128}$/i.test(signature) || !/^[0-9a-f]{64}$/i.test(publicKey)) {
            return false;
        }
        try {
            const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI, Buffer.from(publicKey, 'hex')]), format: 'der', type: 'spki' });
            return verify(null, Buffer.concat([Buffer.from(timestamp, 'utf8'), Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8')]), key, Buffer.from(signature, 'hex'));
        } catch {
            return false;
        }
    }
}
