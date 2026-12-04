/**
 * Laravel\Fortify\Fortify and Features (vendor/laravel/fortify/src), the parts the
 * app uses, reading config('fortify.*') like PHP:
 *
 *   Features.enabled(Features.twoFactorAuthentication())
 *   Fortify.username()           // 'email'
 *   Fortify.redirects('login')   // config('fortify.home')
 */
import { config, setConfig } from '@/server/laravel/config';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { Str } from '@/server/laravel/str';
import type { Request } from '@/server/http/Request';

export const Features = {
    enabled(feature: string): boolean {
        return (config<string[]>('fortify.features', []) ?? []).includes(feature);
    },
    optionEnabled(feature: string, option: string): boolean {
        return Features.enabled(feature) && config(`fortify-options.${feature}.${option}`) === true;
    },
    hasProfileFeatures(): boolean {
        return Features.enabled(Features.updateProfileInformation()) || Features.enabled(Features.updatePasswords()) || Features.enabled(Features.twoFactorAuthentication()) || Features.enabled(Features.passkeys());
    },
    canUpdateProfileInformation(): boolean {
        return Features.enabled(Features.updateProfileInformation());
    },
    hasSecurityFeatures(): boolean {
        return Features.enabled(Features.updatePasswords()) || Features.canManageTwoFactorAuthentication() || Features.canManagePasskeys();
    },
    canUpdatePasswords(): boolean {
        return Features.enabled(Features.updatePasswords());
    },
    canManageTwoFactorAuthentication(): boolean {
        return Features.enabled(Features.twoFactorAuthentication());
    },
    canManagePasskeys(): boolean {
        return Features.enabled(Features.passkeys());
    },
    registration: () => 'registration',
    resetPasswords: () => 'reset-passwords',
    emailVerification: () => 'email-verification',
    updateProfileInformation: () => 'update-profile-information',
    updatePasswords: () => 'update-passwords',
    /** Features::twoFactorAuthentication($options): non-empty options replace config('fortify-options.two-factor-authentication'). */
    twoFactorAuthentication: (options: Record<string, unknown> = {}) => {
        if (Object.keys(options).length > 0) setConfig({ 'fortify-options.two-factor-authentication': options });
        return 'two-factor-authentication';
    },
    passkeys: () => 'passkeys',
};

export const Fortify = {
    username(): string {
        return config<string>('fortify.username', 'email') ?? 'email';
    },
    email(): string {
        return config<string>('fortify.email', 'email') ?? 'email';
    },
    /** Fortify::redirects(): config('fortify.redirects.<x>') ?? default ?? config('fortify.home'). */
    redirects(redirect: string, fallback: string | null = null): string {
        return config<string | null>(`fortify.redirects.${redirect}`, null) ?? fallback ?? String(config('fortify.home'));
    },
    /** Fortify::confirmsTwoFactorAuthentication(). */
    confirmsTwoFactorAuthentication(): boolean {
        return Features.enabled(Features.twoFactorAuthentication()) && Features.optionEnabled(Features.twoFactorAuthentication(), 'confirm');
    },
};

/** Laravel\Fortify\LoginRateLimiter (the 5-a-minute counter the pipeline bumps and clears). */
export const LoginRateLimiter = {
    throttleKey(req: Request): string {
        return Str.transliterate(String(req.input(Fortify.username()) ?? '').toLowerCase() + '|' + req.ip());
    },
    attempts(req: Request): Promise<number> {
        return RateLimiter.attempts(LoginRateLimiter.throttleKey(req));
    },
    tooManyAttempts(req: Request): Promise<boolean> {
        return RateLimiter.tooManyAttempts(LoginRateLimiter.throttleKey(req), 5);
    },
    async increment(req: Request): Promise<void> {
        await RateLimiter.hit(LoginRateLimiter.throttleKey(req), 60);
    },
    availableIn(req: Request): Promise<number> {
        return RateLimiter.availableIn(LoginRateLimiter.throttleKey(req));
    },
    clear(req: Request): Promise<void> {
        return RateLimiter.clear(LoginRateLimiter.throttleKey(req));
    },
};

/** Illuminate\Support\Timebox::call(): the call takes at least `microseconds`, thrown or not, unless it returns early. */
export async function timebox<T>(microseconds: number, fn: (box: { returnEarly(): void }) => Promise<T>): Promise<T> {
    const start = performance.now();
    let early = false;
    let result: T | undefined;
    let error: unknown = null;
    let threw = false;
    try {
        result = await fn({ returnEarly: () => void (early = true) });
    } catch (e) {
        threw = true;
        error = e;
    }
    const remaining = microseconds / 1000 - (performance.now() - start);
    if (!early && remaining > 0) await new Promise((r) => setTimeout(r, remaining));
    if (threw) throw error;
    return result as T;
}
