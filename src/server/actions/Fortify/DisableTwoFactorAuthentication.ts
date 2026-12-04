/**
 * App\Actions\Fortify\DisableTwoFactorAuthentication, bound over Fortify's action
 * (FortifyServiceProvider::register): turning two-factor off needs a current code
 * from the authenticator app or a recovery code. Confirming the password alone isn't
 * enough: it lasts a few hours, and an account that signs in with Google or GitHub
 * has none. A setup that was never confirmed is cleared without a code.
 */
import type { Request } from '@/server/http/Request';
import { scoped } from '@/server/context';
import { decrypt } from '@/server/laravel/encrypter';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { hashEquals } from '@/server/laravel/hmac';
import { User } from '@/server/models/User';
import { DisableTwoFactorAuthentication as FortifyDisableTwoFactorAuthentication } from '@/server/fortify/actions/DisableTwoFactorAuthentication';
import { twoFactorProvider } from '@/server/fortify/TwoFactorAuthenticationProvider';

export const WRONG_CODES_PER_MINUTE = 5;

export async function DisableTwoFactorAuthentication(user: User): Promise<void> {
    if (user instanceof User && user.two_factor_confirmed_at != null) {
        await checkCode(user, scoped<Request>('request')?.input('code'));
    }

    await FortifyDisableTwoFactorAuthentication(user);
}

async function checkCode(user: User, input: unknown): Promise<void> {
    const code = typeof input === 'string' ? input.trim() : '';
    if (code === '') {
        throw ValidationException.withMessages({ code: __('Enter a code from your authenticator app, or a recovery code.') });
    }

    const attempts = `two-factor-off:${user.id}`;
    if (await RateLimiter.tooManyAttempts(attempts, WRONG_CODES_PER_MINUTE)) {
        throw ValidationException.withMessages({ code: __('Too many wrong codes. Try again in a minute.') });
    }
    if (!(await matches(user, code))) {
        await RateLimiter.hit(attempts, 60);

        throw ValidationException.withMessages({ code: __('That code didn’t work. Enter the current code from your authenticator app, or one of your recovery codes.') });
    }
    await RateLimiter.clear(attempts);
}

async function matches(user: User, code: string): Promise<boolean> {
    const digits = code.replaceAll(' ', '');
    if (user.two_factor_secret != null && /^\d{6}$/.test(digits) && (await twoFactorProvider().verify(String(decrypt(user.two_factor_secret)), digits))) {
        return true;
    }
    const recovery: unknown[] = user.two_factor_recovery_codes != null ? toArray(user.recoveryCodes()) : [];

    return recovery.some((known) => typeof known === 'string' && hashEquals(known, code));
}

/** (array) $value. */
function toArray(value: unknown): unknown[] {
    if (value == null) return [];
    if (Array.isArray(value)) return value;
    if (typeof value === 'object') return Object.values(value);
    return [value];
}
