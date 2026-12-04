/**
 * Laravel\Passkeys\Actions\GenerateRegistrationOptions: options for adding a passkey.
 * ES256 then RS256, discoverable credential and user verification required, any
 * authenticator, no attestation, the user's passkeys excluded.
 */
import crypto from 'node:crypto';
import type { User } from '@/server/models/User';
import { Passkeys } from '../Passkeys';
import { b64uDecodeNoPadding, type PublicKeyCredentialCreationOptions, type PublicKeyCredentialDescriptor } from '../WebAuthn';

export class GenerateRegistrationOptions {
    static phpClass = 'Laravel\\Passkeys\\Actions\\GenerateRegistrationOptions';

    async __invoke(user: User): Promise<PublicKeyCredentialCreationOptions> {
        return {
            kind: 'creation',
            rp: { id: Passkeys.relyingPartyId(), name: Passkeys.relyingPartyName() },
            user: { id: user.getPasskeyUserHandle(), name: user.getPasskeyUsername(), displayName: user.getPasskeyDisplayName() },
            challenge: crypto.randomBytes(32),
            pubKeyCredParams: this.supportedAlgorithms(),
            authenticatorSelection: this.authenticatorSelection(),
            attestation: 'none',
            excludeCredentials: await this.excludedCredentials(user),
            timeout: Passkeys.timeout(),
            hints: [],
        };
    }

    /** AuthenticatorSelectionCriteria::create(no preference, UV required, resident key required). */
    authenticatorSelection(): PublicKeyCredentialCreationOptions['authenticatorSelection'] {
        return { authenticatorAttachment: null, userVerification: 'required', residentKey: 'required', requireResidentKey: true };
    }

    async excludedCredentials(user: User): Promise<PublicKeyCredentialDescriptor[]> {
        const passkeys = await user.passkeys().get();
        return passkeys.map((passkey) => ({ type: 'public-key', id: b64uDecodeNoPadding(passkey.credential_id), transports: [] }));
    }

    supportedAlgorithms(): { type: string; alg: number }[] {
        return [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -257 },
        ];
    }
}
