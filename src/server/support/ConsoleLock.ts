/**
 * App\Support\ConsoleLock (app/Support/ConsoleLock.php): the terminal and other
 * console tools unlock for a while with a two-factor code, per session.
 *
 * PHP resolves it from the container with the request's session; here it takes
 * the session: `new ConsoleLock(req.session())`.
 */
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { decrypt } from '@/server/laravel/encrypter';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { twoFactorProvider, type TwoFactorAuthenticationProviderContract } from '@/server/fortify/TwoFactorAuthenticationProvider';
import type { Session } from '@/server/http/session';
import type { User } from '@/server/models/User';

const KEY = 'console.unlocked_until';

const WRONG_CODES_PER_MINUTE = 5;

export class ConsoleLock {
    static readonly MINUTES = 15;

    constructor(
        private readonly session: Session,
        private readonly provider: TwoFactorAuthenticationProviderContract = twoFactorProvider(),
    ) {}

    requiresSetup(user: User): boolean {
        return !user.hasEnabledTwoFactorAuthentication();
    }

    unlockedUntil(): Carbon | null {
        const until = this.session.get(KEY);

        return typeof until === 'number' && Number.isInteger(until) && until > now().getTimestamp() ? Carbon.createFromTimestamp(until) : null;
    }

    isUnlocked(user: User): boolean {
        return !this.requiresSetup(user) && this.unlockedUntil() !== null;
    }

    async unlock(user: User, code: string): Promise<boolean> {
        if (this.requiresSetup(user) || user.two_factor_secret == null) return false;

        const attempts = `console-unlock:${user.id}`;
        if (await RateLimiter.tooManyAttempts(attempts, WRONG_CODES_PER_MINUTE)) return false;

        if (!(await this.provider.verify(String(decrypt(user.two_factor_secret)), code))) {
            await RateLimiter.hit(attempts, 60);

            return false;
        }
        await RateLimiter.clear(attempts);
        this.session.put(KEY, now().addMinutes(ConsoleLock.MINUTES).getTimestamp());

        return true;
    }

    async unlockedWith(user: User, code: unknown): Promise<boolean> {
        return this.isUnlocked(user) || (typeof code === 'string' && code !== '' && (await this.unlock(user, code)));
    }

    async confirm(user: User, code: string | null): Promise<string | null> {
        if (this.isUnlocked(user)) return null;
        if (code === null || code === '') return 'Enter the 6-digit code from your authenticator app.';

        const key = `console-code:${user.id}`;
        if (await RateLimiter.tooManyAttempts(key, 5)) return 'Too many tries. Wait a minute, then use a fresh code.';
        if (!(await this.unlock(user, code))) {
            await RateLimiter.hit(key);

            return 'That code didn’t work. Use the current one from your authenticator app.';
        }

        return null;
    }

    lock(): void {
        this.session.forget(KEY);
    }
}
