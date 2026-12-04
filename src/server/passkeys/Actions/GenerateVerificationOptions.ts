/**
 * Laravel\Passkeys\Actions\GenerateVerificationOptions: options for signing in (no user:
 * discoverable credentials, empty allow list) or confirming (the user's passkeys allowed).
 */
import crypto from 'node:crypto';
import type { User } from '@/server/models/User';
import { Passkeys } from '../Passkeys';
import { b64uDecodeNoPadding, type PublicKeyCredentialDescriptor, type PublicKeyCredentialRequestOptions } from '../WebAuthn';

export class GenerateVerificationOptions {
    static phpClass = 'Laravel\\Passkeys\\Actions\\GenerateVerificationOptions';

    async __invoke(user: User | null = null): Promise<PublicKeyCredentialRequestOptions> {
        return {
            kind: 'request',
            challenge: crypto.randomBytes(32),
            rpId: Passkeys.relyingPartyId(),
            allowCredentials: await this.allowCredentials(user),
            userVerification: 'required',
            timeout: Passkeys.timeout(),
            hints: [],
        };
    }

    async allowCredentials(user: User | null): Promise<PublicKeyCredentialDescriptor[]> {
        if (user === null) return [];
        const passkeys = await user.passkeys().get();
        return passkeys.map((passkey) => ({ type: 'public-key', id: b64uDecodeNoPadding(passkey.credential_id), transports: [] }));
    }
}
