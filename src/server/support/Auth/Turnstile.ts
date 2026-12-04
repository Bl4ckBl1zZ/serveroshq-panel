/**
 * App\Support\Auth\Turnstile (app/Support/Auth/Turnstile.php): Cloudflare's check that
 * a sign-up came from a person. Off (always passes) until both keys are set; a
 * failure to reach Cloudflare lets the sign-up through.
 */
import { Http } from '@/server/httpClient';
import { config } from '@/server/laravel/config';
import { Log } from '@/server/log';
import { boolval } from '@/server/laravel/php';
import { blank } from '@/server/laravel/validation/support';

const filled = (value: unknown): boolean => !blank(value);

export class Turnstile {
    static phpClass = 'App\\Support\\Auth\\Turnstile';

    static readonly VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

    static enabled(): boolean {
        return filled(config('services.turnstile.site_key')) && filled(config('services.turnstile.secret_key'));
    }

    static siteKey(): string | null {
        return Turnstile.enabled() ? String(config('services.turnstile.site_key')) : null;
    }

    async passes(token: string | null, ip: string | null): Promise<boolean> {
        if (!Turnstile.enabled()) return true;
        if (token === null || token === '') return false;

        let response;
        try {
            // array_filter(): drops falsy values ('' and null).
            const form = Object.fromEntries(
                Object.entries({ secret: config('services.turnstile.secret_key'), response: token, remoteip: ip }).filter(([, v]) => boolval(v)),
            );
            response = await Http.asForm().timeout(8).post(Turnstile.VERIFY_URL, form);
        } catch (e) {
            Log.warning('Turnstile check failed to run', { error: e instanceof Error ? e.message : String(e) });
            return true;
        }

        return response.successful() && response.json('success') === true;
    }
}

/** app(Turnstile::class). */
export function turnstile(): Turnstile {
    return new Turnstile();
}
