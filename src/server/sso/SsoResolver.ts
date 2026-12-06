/**
 * App\Sso\SsoResolver (app/Sso/SsoResolver.php): the addresses a host name resolves to, so
 * SsoHttp can check them and pin the one it connects to. Bound in the container
 * (`app.instance(SsoResolver.phpClass, ...)`), so tests answer without DNS.
 */
import dns from 'node:dns';
import { app } from '@/server/laravel/container';
import { filterIp } from '@/server/laravel/ip';

export class SsoResolver {
    static phpClass = 'App\\Sso\\SsoResolver';

    async lookup(host: string): Promise<string[]> {
        host = host.replace(/^\[+|\]+$/g, '');
        if (filterIp(host)) return [host];
        const addresses: string[] = [];
        for (const resolve of [dns.promises.resolve4, dns.promises.resolve6]) {
            try {
                addresses.push(...(await resolve(host)));
            } catch {
                // No records of that kind.
            }
        }
        if (addresses.length === 0) {
            try {
                addresses.push(...(await dns.promises.lookup(host, { all: true, family: 4 })).map((a) => a.address));
            } catch {
                // Doesn't resolve.
            }
        }
        return [...new Set(addresses)];
    }

    static instance(): SsoResolver {
        return app.make<SsoResolver>(SsoResolver.phpClass, () => new SsoResolver());
    }
}
