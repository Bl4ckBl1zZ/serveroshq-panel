/**
 * The app's named rate limiters (RateLimiter::for in
 * FortifyServiceProvider::configureRateLimiting and AppServiceProvider::boot),
 * registered on the compat RateLimiter (laravel/rateLimiter.ts) where
 * ThrottlePerRoute looks them up: `throttle:login`.
 */
import { sql } from 'kysely';
import { Limit, RateLimiter } from '@/server/laravel/rateLimiter';
import { Str } from '@/server/laravel/str';
import { resolveMorph } from '@/server/orm/Model';
import { ThrottleRequestsException, type HttpResponse } from './responses';
import type { Request } from './Request';

export { Limit };

/** FortifyServiceProvider: a lockout records an AccountEvent (when the model port provides AccountEvent::lockout). */
async function recordLockout(req: Request): Promise<void> {
    const email = String(req.input('email') ?? '').trim().toLowerCase();
    const AccountEvent = resolveMorph('App\\Models\\AccountEvent') as unknown as { lockout?: (user: unknown) => Promise<unknown> } | undefined;
    if (!AccountEvent || typeof AccountEvent.lockout !== 'function') return;
    const User = resolveMorph('App\\Models\\User');
    const user = email === '' || !User ? null : await User.query().whereRaw(sql`lower(email) = ${email}`).first();
    await AccountEvent.lockout(user);
}

export function registerLimiters(): void {
    RateLimiter.for('two-factor', (req: Request) => Limit.perMinute(5).by(req.session().get('login.id')));

    RateLimiter.for('login', (req: Request) => {
        const key = Str.transliterate(String(req.input('email') ?? '').toLowerCase() + '|' + req.ip());
        const lockedOut = async (r: unknown, headers: Record<string, string>): Promise<HttpResponse> => {
            // The PHP callback records the lockout, then throws.
            await recordLockout(r as Request);
            throw new ThrottleRequestsException('Too Many Attempts.', headers);
        };
        return [Limit.perMinute(5).by(key).response(lockedOut), Limit.perMinutes(5, 10).by('five-minutes|' + key).response(lockedOut)];
    });

    RateLimiter.for('passkeys', (req: Request) => Limit.perMinute(10).by(String(req.input('credential.id') || (req.hasSession() ? req.session().getId() : '')) + '|' + req.ip()));

    RateLimiter.for('docs-assistant', (req: Request) => [Limit.perMinute(6).by('docs-assistant|' + req.ip()), Limit.perDay(60).by('docs-assistant-day|' + req.ip())]);
    RateLimiter.for('gateway-hello', (req: Request) => Limit.perMinute(30).by('gateway-hello|' + String(req.input('hello.machine_id', req.ip()))));
    RateLimiter.for('gateway-ingest', (req: Request) => Limit.perMinute(600).by('gateway-ingest|' + String(req.routeParameter('uid', ''))));
    RateLimiter.for('gateway-closed', (req: Request) => Limit.perMinute(60).by('gateway-closed|' + String(req.routeParameter('uid', ''))));
}

registerLimiters();
