/**
 * Laravel\Passkeys\Actions\StorePasskey: check the attestation against the session's
 * options, refuse a credential that is already registered, store it, then
 * PasskeyRegistered.
 */
import { Event } from '@/server/events';
import { PasskeyRegistered } from '@/server/events/framework';
import { Passkey } from '@/server/models/Passkey';
import type { User } from '@/server/models/User';
import { InvalidPasskeyException } from '../InvalidPasskeyException';
import { Passkeys } from '../Passkeys';
import { b64uEncode, checkAttestation, credentialRecordToArray, type CredentialRecord, type PublicKeyCredential, type PublicKeyCredentialCreationOptions } from '../WebAuthn';

export class StorePasskey {
    static phpClass = 'Laravel\\Passkeys\\Actions\\StorePasskey';

    async __invoke(user: User, name: string, credential: PublicKeyCredential, options: PublicKeyCredentialCreationOptions): Promise<Passkey> {
        const response = credential.response;
        if (response.kind !== 'attestation') throw InvalidPasskeyException.make('Unable to register passkey. Please try again.');
        const source = await checkAttestation(response, credential, options, Passkeys.relyingPartyId());
        await this.ensureCredentialIsUnique(source);
        const passkey = await this.createPasskey(user, name, source);
        await Event.dispatch(new PasskeyRegistered(user, passkey));
        return passkey;
    }

    protected async ensureCredentialIsUnique(source: CredentialRecord): Promise<void> {
        const exists = await Passkey.query().where('credential_id', b64uEncode(source.publicKeyCredentialId)).exists();
        if (exists) throw InvalidPasskeyException.make('Unable to register this passkey.');
    }

    async createPasskey(user: User, name: string, source: CredentialRecord): Promise<Passkey> {
        return user.passkeys().create({
            name,
            credential_id: b64uEncode(source.publicKeyCredentialId),
            credential: credentialRecordToArray(source),
        });
    }
}
