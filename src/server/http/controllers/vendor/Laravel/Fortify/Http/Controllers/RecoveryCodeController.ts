/**
 * Laravel\Fortify\Http\Controllers\RecoveryCodeController.
 *
 * index: two-factor.recovery-codes, the decrypted codes (or `[]`).
 * store: two-factor.regenerate-recovery-codes, eight new codes.
 */
import { GenerateNewRecoveryCodes } from '@/server/fortify/actions/GenerateNewRecoveryCodes';
import { RECOVERY_CODES_GENERATED, statusResponse } from '@/server/fortify/twoFactorResponses';
import { json } from '@/server/http/responses';
import type { Handler } from '@/server/http/types';
import { decrypt } from '@/server/laravel/encrypter';
import type { User } from '@/server/models/User';

export const index: Handler = async (req) => {
    const user = req.user<User>() as User;
    if (!user.two_factor_secret || !user.two_factor_recovery_codes) return [];

    return json(JSON.parse(String(decrypt(user.two_factor_recovery_codes))));
};

export const store: Handler = async (req) => {
    await GenerateNewRecoveryCodes(req.user<User>() as User);

    return statusResponse(req, RECOVERY_CODES_GENERATED);
};
