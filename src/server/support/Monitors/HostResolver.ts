/**
 * App\Support\Monitors\HostResolver (app/Support/Monitors/HostResolver.php): the pinned DNS
 * lookup every outbound call to a user-given host goes through. A name resolves only when every
 * answer is public (unless a self-hosted install allows private targets); IPv4 first.
 *
 *   await hostResolver().resolve('shop.example.com')   // ['93.184.215.14', '2606:4700::1111'] or []
 *
 * Bound under its PHP class name, so a test swaps the DNS with
 * `app.instance(HostResolver.KEY, new (class extends HostResolver { protected override async addresses(host) { ... } })())`.
 */
import dns from 'node:dns';
import { app } from '@/server/laravel/container';
import { config } from '@/server/laravel/config';
import { checkIp, filterIp, PRIVATE_SUBNETS } from '@/server/laravel/ip';
import { Edition } from '@/server/support/Edition';

const BLOCKED = [...PRIVATE_SUBNETS, '192.0.0.0/24', '192.88.99.0/24', '224.0.0.0/4', '::ffff:0:0:0/96', '100::/64', '2001:10::/28', '2001:20::/28', 'ff00::/8'];

export class HostResolver {
    static phpClass = 'App\\Support\\Monitors\\HostResolver';
    static readonly KEY = 'App\\Support\\Monitors\\HostResolver';

    async resolve(host: string): Promise<string[]> {
        return this.lookup(host, this.privateAllowed());
    }

    async resolveOnLan(host: string): Promise<string[]> {
        return this.lookup(host, Edition.selfHosted());
    }

    allowed(ip: string): boolean {
        return this.permits(ip, this.privateAllowed());
    }

    private async lookup(host: string, priv: boolean): Promise<string[]> {
        const trimmed = host.replace(/^[[\]]+|[[\]]+$/g, '');

        if (filterIp(trimmed)) return this.permits(trimmed, priv) ? [trimmed] : [];

        const addresses = await this.addresses(trimmed);
        for (const ip of addresses) {
            if (!this.permits(ip, priv)) return [];
        }

        // usort by "contains a colon": stable, IPv4 first.
        return [...addresses].sort((a, b) => Number(a.includes(':')) - Number(b.includes(':')));
    }

    /** dns_get_record(A|AAAA), else gethostbynamel. */
    protected async addresses(host: string): Promise<string[]> {
        const found: string[] = [];
        for (const query of [dns.promises.resolve4, dns.promises.resolve6]) {
            try {
                found.push(...(await query(host)));
            } catch {
                // no records of this kind
            }
        }
        if (found.length > 0) return found;
        try {
            return (await dns.promises.lookup(host, { all: true, family: 4 })).map((a) => a.address);
        } catch {
            return [];
        }
    }

    private permits(ip: string, priv: boolean): boolean {
        if (!filterIp(ip)) return false;
        if (priv) return true;
        return filterIp(ip, { noPriv: true, noRes: true }) && !checkIp(ip, BLOCKED);
    }

    private privateAllowed(): boolean {
        return Edition.selfHosted() && Boolean(config('monitors.allow_private'));
    }
}

/** app(HostResolver::class). */
export function hostResolver(): HostResolver {
    return app.make<HostResolver>(HostResolver.KEY, () => new HostResolver());
}
