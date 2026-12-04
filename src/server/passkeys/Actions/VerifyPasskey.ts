/**
 * Laravel\Passkeys\Actions\VerifyPasskey: find the passkey by credential id (locked),
 * check it belongs to the user when there is one, check the assertion, write the
 * updated CredentialRecord and last_used_at back, then PasskeyVerified; all in one
 * transaction.
 *
 * Resolved through the container under the PHP class name (`resolveVerifyPasskey`) so
 * tests can swap it, as tests/Feature/Auth/RememberMeTest.php does with app()->bind().
 */
import { transaction } from '@/server/db';
import { Event } from '@/server/events';
import { PasskeyVerified } from '@/server/events/framework';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Passkey } from '@/server/models/Passkey';
import type { User } from '@/server/models/User';
import { InvalidPasskeyException } from '../InvalidPasskeyException';
import { Passkeys } from '../Passkeys';
import { b64uEncode, checkAssertion, credentialRecordFromArray, credentialRecordToArray, type AuthenticatorAssertionResponse, type CredentialRecord, type PublicKeyCredential, type PublicKeyCredentialRequestOptions } from '../WebAuthn';

export class VerifyPasskey {
    static phpClass = 'Laravel\\Passkeys\\Actions\\VerifyPasskey';

    async __invoke(credential: PublicKeyCredential, options: PublicKeyCredentialRequestOptions, user: User | null = null): Promise<Passkey> {
        const response = this.getResponse(credential);
        return transaction(async () => {
            const passkey = await this.getPasskey(credential, true);
            this.ensurePasskeyBelongsToUser(passkey, user);
            const source = await this.validate(response, credential, passkey, options);
            await this.updatePasskey(passkey, source);
            await Event.dispatch(new PasskeyVerified(await passkey.related<User>('user'), passkey));
            return passkey;
        });
    }

    protected getResponse(credential: PublicKeyCredential): AuthenticatorAssertionResponse {
        if (credential.response.kind !== 'assertion') throw InvalidPasskeyException.make('Unable to verify passkey. Please try again.');
        return credential.response;
    }

    async getPasskey(credential: PublicKeyCredential, lock = false): Promise<Passkey> {
        const query = Passkey.query().where('credential_id', b64uEncode(credential.rawId));
        if (lock) query.lockForUpdate();
        const passkey = await query.first();
        if (!passkey) throw InvalidPasskeyException.make('Passkey not recognized. It may have been removed from your account.');
        return passkey;
    }

    ensurePasskeyBelongsToUser(passkey: Passkey, user: User | null): void {
        if (user === null) return;
        const identifier = user.getKey();
        if (identifier === null || identifier === undefined || typeof identifier === 'object' || String(passkey.user_id) !== String(identifier)) {
            throw InvalidPasskeyException.make('Passkey not recognized. It may have been removed from your account.');
        }
    }

    protected async validate(response: AuthenticatorAssertionResponse, credential: PublicKeyCredential, passkey: Passkey, options: PublicKeyCredentialRequestOptions): Promise<CredentialRecord> {
        const source = credentialRecordFromArray(passkey.credential);
        return checkAssertion(source, response, credential, options, Passkeys.relyingPartyId(), source.userHandle);
    }

    /** The counter (clone detection) and backup state are written back on every use. */
    async updatePasskey(passkey: Passkey, source: CredentialRecord): Promise<void> {
        await passkey.forceFill({ credential: credentialRecordToArray(source), last_used_at: now() }).save();
    }
}

/** app(VerifyPasskey::class). */
export function resolveVerifyPasskey(): VerifyPasskey {
    return app.make<VerifyPasskey>(VerifyPasskey.phpClass, () => new VerifyPasskey());
}
