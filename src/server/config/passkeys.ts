/**
 * config('passkeys'): vendor/laravel/passkeys/config/passkeys.php, then overwritten
 * by FortifyServiceProvider::configurePasskeys() from config('fortify.*').
 * Must load after `fortify` and `fortify-options` (see index.ts).
 *
 * `user_handle_secret` is the literal APP_KEY string (`base64:...`) unless
 * PASSKEYS_USER_HANDLE_SECRET is set: the passkey user handle HMAC key.
 */
import { config } from '@/server/laravel/config';
import { parseUrlHost } from '@/server/laravel/php';
import type { Cfg } from './helpers';

const passkeysConfig = (): Cfg => {
    const limiter = config<string | null>('fortify.limiters.passkeys');
    return {
        relying_party_id: config('fortify.passkeys.relying_party_id', parseUrlHost(config<string | null>('app.url'))),
        allowed_origins: config('fortify.passkeys.allowed_origins', [config('app.url')]),
        user_handle_secret: config('fortify.passkeys.user_handle_secret', config('app.key')),
        timeout: config('fortify.passkeys.timeout', 60000),
        guard: config('fortify.guard', 'web'),
        middleware: config('fortify.middleware', ['web']),
        management_middleware: config('fortify-options.passkeys.confirmPassword', true) ? ['password.confirm'] : [],
        throttle: limiter ? 'throttle:' + limiter : null,
        redirect: config('fortify.redirects.login') ?? config('fortify.home'),
    };
};

export default passkeysConfig;
