/**
 * The Password facade (Illuminate\Support\Facades\Password, PasswordBrokerManager)
 * with the database token repository, configured from config('auth.passwords.<name>').
 *
 *   const status = await Password.broker().sendResetLink({ email });
 *   status === Password.RESET_LINK_SENT
 *   await Password.broker().createToken(user);
 */
import { config } from '@/server/laravel/config';
import { NotPortedError } from '@/server/models/hooks/notPorted';
import { DatabaseTokenRepository } from './DatabaseTokenRepository';
import { INVALID_TOKEN, INVALID_USER, PASSWORD_RESET, PasswordBroker, RESET_LINK_SENT, RESET_THROTTLED } from './PasswordBroker';

export { DatabaseTokenRepository, type CanResetPassword } from './DatabaseTokenRepository';
export { PasswordBroker, RESET_LINK_SENT, PASSWORD_RESET, INVALID_USER, INVALID_TOKEN, RESET_THROTTLED } from './PasswordBroker';

/** PasswordBrokerManager::createTokenRepository's key: APP_KEY with a `base64:` prefix decoded. */
function hashKey(): string | Buffer {
    const key = String(config('app.key') ?? '');
    return key.startsWith('base64:') ? Buffer.from(key.slice(7), 'base64') : key;
}

export const Password = {
    RESET_LINK_SENT,
    PASSWORD_RESET,
    INVALID_USER,
    INVALID_TOKEN,
    RESET_THROTTLED,

    /** Password::broker($name): a broker for config('auth.passwords.<name>'). */
    broker(name: string | null = null): PasswordBroker {
        const which = name ?? String(config('auth.defaults.passwords') ?? 'users');
        const cfg = config<Record<string, unknown> | null>(`auth.passwords.${which}`, null);
        if (cfg === null || cfg === undefined) throw new Error(`Password resetter [${which}] is not defined.`);
        if (cfg.driver === 'cache') throw new NotPortedError('Illuminate\\Auth\\Passwords\\CacheTokenRepository (auth.passwords.*.driver = cache)');

        const tokens = new DatabaseTokenRepository(String(cfg.table), hashKey(), Number(cfg.expire ?? 60) * 60, Number(cfg.throttle ?? 0));

        return new PasswordBroker(tokens, undefined, Number(config('auth.timebox_duration', 200000) ?? 200000));
    },
};
