/**
 * App\Support\Domains\DomainResolver (app/Support/Domains/DomainResolver.php): a domain's
 * A/AAAA addresses and its CNAME target, from DNS. Bound in the container under its PHP
 * class name, so a test can put a fake in its place:
 *
 *   app.instance(DomainResolver.KEY, new (class extends DomainResolver { override async addresses(d) { ... } })());
 *   await domainResolver().addresses('ops.example.com')   // ['203.0.113.1']
 *
 * Owned by apps-deploy (DomainCheck); made here because CustomDomains needs it first.
 */
import dns from 'node:dns';
import { app } from '@/server/laravel/container';

export class DomainResolver {
    static readonly KEY = 'App\\Support\\Domains\\DomainResolver';

    /** dns_get_record($domain, DNS_A | DNS_AAAA): every address, once; none when the lookup fails. */
    async addresses(domain: string): Promise<string[]> {
        const found: string[] = [];
        for (const query of [dns.promises.resolve4, dns.promises.resolve6]) {
            try {
                for (const ip of await query(domain)) if (ip !== '' && !found.includes(ip)) found.push(ip);
            } catch {
                // @dns_get_record(): a failed lookup is no records.
            }
        }
        return found;
    }

    /** The CNAME's target, lower case without the trailing dot, or null. */
    async cname(domain: string): Promise<string | null> {
        try {
            const target = (await dns.promises.resolveCname(domain))[0];
            return typeof target === 'string' && target !== '' ? target.replace(/\.+$/, '').toLowerCase() : null;
        } catch {
            return null;
        }
    }
}

/** app(DomainResolver::class). */
export function domainResolver(): DomainResolver {
    return app.make<DomainResolver>(DomainResolver.KEY, () => new DomainResolver());
}
