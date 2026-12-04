/**
 * The parts of Laravel\Fortify\TwoFactorAuthenticatable that live outside the User
 * model here (recoveryCodes/replaceRecoveryCode/hasEnabledTwoFactorAuthentication
 * are on User): the QR code for the authenticator app.
 *
 *   twoFactorQrCodeUrl(user)  // otpauth://totp/<app.name>:<email>?secret=...
 *   await twoFactorQrCodeSvg(user)
 *
 * The SVG comes from the `qrcode` package with BaconQrCode's settings (error
 * correction L, 192 px, no margin, rgb(45,55,72) on white). The markup differs from
 * Bacon's, the code it draws is the same.
 */
import QRCode from 'qrcode';
import { config } from '@/server/laravel/config';
import { decrypt } from '@/server/laravel/encrypter';
import type { User } from '@/server/models/User';
import { Fortify } from './Fortify';
import { twoFactorProvider } from './TwoFactorAuthenticationProvider';

/** PHP empty(): null, '', '0', 0, false, []. */
export function phpEmpty(value: unknown): boolean {
    return value == null || value === '' || value === '0' || value === 0 || value === false || (Array.isArray(value) && value.length === 0);
}

export function twoFactorQrCodeUrl(user: User): string {
    return twoFactorProvider().qrCodeUrl(String(config('app.name') ?? ''), String(user.getAttribute(Fortify.username()) ?? ''), String(decrypt(user.two_factor_secret)));
}

export async function twoFactorQrCodeSvg(user: User): Promise<string> {
    const svg = await QRCode.toString(twoFactorQrCodeUrl(user), {
        type: 'svg',
        errorCorrectionLevel: 'L',
        margin: 0,
        width: 192,
        color: { dark: '#2d3748ff', light: '#ffffffff' },
    });
    // Bacon starts with an XML declaration that Fortify cuts off; qrcode has none.
    return svg.startsWith('<?xml') ? svg.slice(svg.indexOf('\n') + 1).trim() : svg.trim();
}
