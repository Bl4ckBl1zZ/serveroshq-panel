/** Laravel\Fortify\Http\Controllers\TwoFactorSecretKeyController: two-factor.secret-key, `{secretKey}`. */
import { abort, json } from '@/server/http/responses';
import type { Handler } from '@/server/http/types';
import { decrypt } from '@/server/laravel/encrypter';
import type { User } from '@/server/models/User';

export const show: Handler = async (req) => {
    const user = req.user<User>() as User;
    if (user.two_factor_secret == null) abort(404, 'Two factor authentication has not been enabled.');

    return json({ secretKey: decrypt(user.two_factor_secret) });
};
