/** Laravel\Fortify\Http\Controllers\TwoFactorQrCodeController: two-factor.qr-code, `{svg, url}` or `[]`. */
import { twoFactorQrCodeSvg, twoFactorQrCodeUrl } from '@/server/fortify/TwoFactorAuthenticatable';
import { json } from '@/server/http/responses';
import type { Handler } from '@/server/http/types';
import type { User } from '@/server/models/User';

export const show: Handler = async (req) => {
    const user = req.user<User>() as User;
    if (user.two_factor_secret == null) return [];

    return json({
        svg: await twoFactorQrCodeSvg(user),
        url: twoFactorQrCodeUrl(user),
    });
};
