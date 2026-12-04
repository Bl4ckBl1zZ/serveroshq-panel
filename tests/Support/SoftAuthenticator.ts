/**
 * A software passkey (P-256, "none" attestation): the TypeScript twin of the
 * SoftAuthenticator in port/oracle/probes/PasskeysProbeTest.php, which made the
 * fixtures in tests/fixtures/passkeys. Its output is what @simplewebauthn/browser's
 * startRegistration()/startAuthentication() send.
 */
import crypto from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';

const b64u = (b: Uint8Array | string) => Buffer.from(b).toString('base64url');

export class SoftAuthenticator {
    key: crypto.KeyObject;
    credentialId: Buffer;
    aaguid = Buffer.from('bada5566a7aa401fbd9645619a55120d', 'hex'); // 1Password
    counter = 0;
    /** Authenticator flags for assertions: UP | UV | BE | BS. */
    assertionFlags = 0x01 | 0x04 | 0x08 | 0x10;

    constructor(
        public rpId = 'serveros.test',
        public origin = 'https://serveros.test',
        privateKeyPem?: string,
        credentialId?: Buffer,
    ) {
        this.key = privateKeyPem ? crypto.createPrivateKey(privateKeyPem) : crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
        this.credentialId = credentialId ?? crypto.randomBytes(20);
    }

    cose(): Uint8Array {
        const jwk = crypto.createPublicKey(this.key).export({ format: 'jwk' });
        const map = new Map<number, number | Uint8Array>([
            [1, 2],
            [3, -7],
            [-1, 1],
            [-2, new Uint8Array(Buffer.from(jwk.x!, 'base64url'))],
            [-3, new Uint8Array(Buffer.from(jwk.y!, 'base64url'))],
        ]);
        return isoCBOR.encode(map);
    }

    private authData(flags: number, attested: boolean): Buffer {
        const counter = Buffer.alloc(4);
        counter.writeUInt32BE(this.counter);
        const parts: Uint8Array[] = [crypto.createHash('sha256').update(this.rpId).digest(), Buffer.from([flags]), counter];
        if (attested) {
            const len = Buffer.alloc(2);
            len.writeUInt16BE(this.credentialId.length);
            parts.push(this.aaguid, len, this.credentialId, Buffer.from(this.cose()));
        }
        return Buffer.concat(parts);
    }

    private clientData(type: string, challenge: string): string {
        return JSON.stringify({ type, challenge, origin: this.origin, crossOrigin: false });
    }

    register(options: { challenge: string }, fmt = 'none') {
        const clientData = this.clientData('webauthn.create', options.challenge);
        const authData = this.authData(0x01 | 0x04 | 0x08 | 0x10 | 0x40, true);
        const attestation = isoCBOR.encode(
            new Map<string, unknown>([
                ['fmt', fmt],
                ['attStmt', new Map()],
                ['authData', new Uint8Array(authData)],
            ]) as never,
        );
        const id = b64u(this.credentialId);
        return {
            id,
            rawId: id,
            type: 'public-key',
            response: {
                clientDataJSON: b64u(clientData),
                attestationObject: b64u(attestation),
                transports: ['hybrid', 'internal'],
                publicKeyAlgorithm: -7,
                authenticatorData: b64u(authData),
            },
            clientExtensionResults: {},
            authenticatorAttachment: 'platform',
        };
    }

    assert(options: { challenge: string }, userHandle: Uint8Array | null) {
        this.counter++;
        const clientData = this.clientData('webauthn.get', options.challenge);
        const authData = this.authData(this.assertionFlags, false);
        const signature = crypto.sign('sha256', Buffer.concat([authData, crypto.createHash('sha256').update(clientData).digest()]), this.key);
        const id = b64u(this.credentialId);
        return {
            id,
            rawId: id,
            type: 'public-key',
            response: {
                clientDataJSON: b64u(clientData),
                authenticatorData: b64u(authData),
                signature: b64u(signature),
                ...(userHandle ? { userHandle: b64u(userHandle) } : {}),
            },
            clientExtensionResults: {},
            authenticatorAttachment: 'platform',
        };
    }
}
