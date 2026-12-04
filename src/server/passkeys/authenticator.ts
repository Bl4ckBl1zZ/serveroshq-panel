/**
 * Laravel\Passkeys\Passkey::authenticator() (vendor/laravel/passkeys/src/Passkey.php:75-86):
 * the authenticator's name from the credential's AAGUID (Laravel\Passkeys\Support\Aaguids),
 * or null when the AAGUID is missing, all zeros or not in the list.
 */
import { AAGUIDS, UNKNOWN_AAGUID, type Passkey } from '@/server/models/Passkey';

export function passkeyAuthenticator(passkey: Pick<Passkey, 'credential'>): string | null {
    const credential = passkey.credential as Record<string, unknown> | null | undefined;
    const aaguid = credential?.aaguid;
    if (typeof aaguid !== 'string' || aaguid === UNKNOWN_AAGUID) return null;
    return AAGUIDS[aaguid] ?? null;
}
