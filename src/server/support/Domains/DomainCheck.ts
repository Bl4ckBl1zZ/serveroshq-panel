/**
 * App\Support\Domains\DomainCheck (app/Support/Domains/DomainCheck.php): whether a domain points
 * at the machine (or, behind a Cloudflare Tunnel, at Cloudflare), and the record that would.
 */
import crypto from 'node:crypto';
import { app } from '@/server/laravel/container';
import { checkIp } from '@/server/laravel/ip';
import type { Machine } from '@/server/models/Machine';
import { CloudflareTunnel } from '@/server/support/Machines/CloudflareTunnel';
import { domainResolver, type DomainResolver } from './DomainResolver';

const CLOUDFLARE = [
    '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
    '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
    '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
    '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
    '2a06:98c0::/29', '2c0f:f248::/32',
];

export interface DomainCheckResult {
    domain: string;
    status: string;
    expected: string | null;
    found: string[];
    record: { type: string; name: string; value: string } | null;
    [key: string]: unknown;
}

export class DomainCheck {
    static readonly KEY = 'App\\Support\\Domains\\DomainCheck';

    constructor(private readonly resolver: DomainResolver) {}

    static make(): DomainCheck {
        return app.make<DomainCheck>(DomainCheck.KEY, () => new DomainCheck(domainResolver()));
    }

    check(machine: Machine, domain: string): Promise<DomainCheckResult> {
        return this.lookup(machine, domain.toLowerCase(), domain.toLowerCase());
    }

    async checkWildcard(machine: Machine, domain: string): Promise<DomainCheckResult> {
        domain = domain.toLowerCase();
        const probe = `serveros-check-${crypto.randomBytes(4).toString('hex')}.${domain}`;

        return { ...(await this.lookup(machine, probe, '*.' + domain)), domain: '*.' + domain };
    }

    private async lookup(machine: Machine, domain: string, recordName: string): Promise<DomainCheckResult> {
        if (CloudflareTunnel.active(machine)) return this.throughTunnel(machine, domain, recordName);

        const expected = machine.ip_address || null;
        const found = await this.resolver.addresses(domain);

        const status = found.length === 0 ? 'missing' : expected !== null && found.includes(expected) ? 'ready' : checkIp(found[0], CLOUDFLARE) ? 'proxied' : 'elsewhere';

        return {
            domain,
            status,
            expected,
            found,
            record: expected === null ? null : { type: expected.includes(':') ? 'AAAA' : 'A', name: recordName, value: expected },
        };
    }

    /**
     * Behind a Cloudflare Tunnel the name points at Cloudflare (a proxied CNAME to the
     * tunnel), never at the machine: Cloudflare's addresses are what ready looks like.
     */
    private async throughTunnel(machine: Machine, domain: string, recordName: string): Promise<DomainCheckResult> {
        const target = CloudflareTunnel.target(machine);
        const found = await this.resolver.addresses(domain);

        return {
            domain,
            status: found.length === 0 ? 'missing' : checkIp(found[0], CLOUDFLARE) ? 'ready' : 'elsewhere',
            expected: target,
            found,
            record: target === null ? null : { type: 'CNAME', name: recordName, value: target },
        };
    }
}
