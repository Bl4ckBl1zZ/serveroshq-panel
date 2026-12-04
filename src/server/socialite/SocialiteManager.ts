/**
 * Laravel\Socialite\SocialiteManager (vendor/laravel/socialite/src/SocialiteManager.php)
 * for the drivers the app uses (google, github), and the Socialite facade, bound under
 * Laravel\Socialite\Contracts\Factory so tests can swap it (`Socialite.swap(fake)`).
 *
 *   return Socialite.driver('google').redirect();
 *   const account = await Socialite.driver('github').user();
 *
 * Laravel's manager caches a driver per process, holding the request it was built with;
 * here drivers are cached per request scope, so one person's state never reaches another.
 */
import { scoped, setScoped } from '@/server/context';
import { config } from '@/server/laravel/config';
import { facade } from '@/server/laravel/container';
import type { Request } from '@/server/http/Request';
import { url } from '@/server/http/router';
import type { AbstractProvider, Provider } from './Two/AbstractProvider';
import { GithubProvider } from './Two/GithubProvider';
import { GoogleProvider } from './Two/GoogleProvider';

/** Laravel\Socialite\Contracts\Factory. */
export interface Factory {
    driver(driver?: string | null): Provider;
}

export const FACTORY_KEY = 'Laravel\\Socialite\\Contracts\\Factory';

/** Laravel\Socialite\Exceptions\DriverMissingConfigurationException. */
export class DriverMissingConfigurationException extends Error {
    static make(provider: string, missing: string[]): DriverMissingConfigurationException {
        return new DriverMissingConfigurationException(`Missing required configuration keys [${missing.join(', ')}] for [${provider}] OAuth provider.`);
    }
}

type ProviderClass = new (request: Request, clientId: string, clientSecret: string, redirectUrl: string, guzzle?: Record<string, unknown>) => AbstractProvider;

export class SocialiteManager implements Factory {
    static phpClass = 'Laravel\\Socialite\\SocialiteManager';

    protected customCreators = new Map<string, () => Provider>();

    driver(driver: string | null = null): Provider {
        if (driver === null) throw new Error('No Socialite driver was specified.');
        const cache = this.drivers();
        let provider = cache.get(driver);
        if (!provider) {
            provider = this.createDriver(driver);
            cache.set(driver, provider);
        }
        return provider;
    }

    /** SocialiteManager::with($driver) (an alias of driver()). */
    with(driver: string): Provider {
        return this.driver(driver);
    }

    extend(driver: string, creator: () => Provider): this {
        this.customCreators.set(driver, creator);
        return this;
    }

    forgetDrivers(): this {
        this.drivers().clear();
        return this;
    }

    protected drivers(): Map<string, Provider> {
        let cache = scoped<Map<string, Provider>>('socialite.drivers');
        if (!cache) {
            cache = new Map();
            setScoped('socialite.drivers', cache);
        }
        return cache;
    }

    protected createDriver(driver: string): Provider {
        const custom = this.customCreators.get(driver);
        if (custom) return custom();
        if (driver === 'google') return this.buildProvider(GoogleProvider, config<Record<string, unknown> | null>('services.google', null));
        if (driver === 'github') return this.buildProvider(GithubProvider, config<Record<string, unknown> | null>('services.github', null));
        throw new Error(`Driver [${driver}] not supported.`);
    }

    buildProvider(provider: ProviderClass, cfg: Record<string, unknown> | null): AbstractProvider {
        const missing = ['client_id', 'client_secret', 'redirect'].filter((key) => !(key in (cfg ?? {})));
        if (missing.length > 0) throw DriverMissingConfigurationException.make(provider.name, missing);
        const c = cfg as Record<string, unknown>;
        const request = scoped<Request>('request');
        if (!request) throw new Error('Socialite needs the current request.');

        return new provider(request, String(c.client_id ?? ''), String(c.client_secret ?? ''), this.formatRedirectUrl(c), (c.guzzle as Record<string, unknown> | undefined) ?? {}).scopes(
            (c.scopes as string[] | undefined) ?? [],
        );
    }

    protected formatRedirectUrl(cfg: Record<string, unknown>): string {
        const value = typeof cfg.redirect === 'function' ? (cfg.redirect as () => unknown)() : cfg.redirect;
        const redirect = value === null || value === undefined ? '' : String(value);
        return redirect.startsWith('/') ? url(redirect) : redirect;
    }
}

/** Laravel\Socialite\Facades\Socialite. */
export const Socialite = facade<Factory>(FACTORY_KEY, () => new SocialiteManager());
