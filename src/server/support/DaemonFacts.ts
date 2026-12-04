/**
 * App\Support\DaemonFacts (app/Support/DaemonFacts.php): what the daemon's facts say about a
 * machine: its hosting provider, public and private address, and Docker's bridge.
 */
import { checkIp, filterIp } from '@/server/laravel/ip';

type Facts = Record<string, unknown> | null | undefined;

/**
 * IPv4 ranges that PHP's private and reserved range flags let through but the internet can't
 * reach: shared address space for carrier NAT and overlay networks like Netbird and Tailscale
 * (RFC 6598), IETF protocol assignments (RFC 6890) and benchmarking (RFC 2544).
 */
const NOT_ROUTED = ['100.64.0.0/10', '192.0.0.0/24', '198.18.0.0/15'];

const VIRTUAL = /^(lo|docker|br-|veth|virbr|cni|flannel|tailscale|wg|cilium|kube|podman|lxdbr|lxcbr|incusbr|sos|tun|tap|zt|wt)/;

function addresses(facts: Facts, skipVirtual: boolean): string[] {
    const out: string[] = [];
    for (const iface of iterable(facts?.interfaces)) {
        const record = (iface ?? {}) as Record<string, unknown>;
        if (skipVirtual && VIRTUAL.test(phpString(record.name))) continue;
        for (const address of iterable(record.addresses)) out.push(phpString(address).split('/')[0]);
    }
    return out;
}

function routable(address: string): boolean {
    return filterIp(address, { v4: true, noPriv: true, noRes: true }) && !checkIp(address, NOT_ROUTED);
}

function isPublic(address: string | null): boolean {
    return typeof address === 'string' && (routable(address) || filterIp(address, { v6: true, noPriv: true, noRes: true }));
}

export const DaemonFacts = {
    DEFAULT_BRIDGE: '172.17.0.1',

    provider(facts: Facts): string | null {
        const hosting = facts?.hosting as Record<string, unknown> | undefined;
        const provider = hosting?.provider ?? null;
        return typeof provider === 'string' && ['AWS', 'Google Cloud', 'Azure', 'Hetzner', 'DigitalOcean', 'Linode'].includes(provider) ? provider : null;
    },

    publicAddress(facts: Facts): string | null {
        for (const address of addresses(facts, true)) if (routable(address)) return address;
        return null;
    },

    privateAddress(facts: Facts): string | null {
        for (const address of addresses(facts, true)) {
            if (filterIp(address, { v4: true }) && !filterIp(address, { noPriv: true })) return address;
        }
        return null;
    },

    /** The docker0 interface's IPv4 address, or Docker's default bridge. */
    dockerBridge(facts: Facts): string {
        for (const iface of iterable(facts?.interfaces)) {
            const record = (iface ?? {}) as Record<string, unknown>;
            if (record.name !== 'docker0') continue;
            for (const address of iterable(record.addresses)) {
                const ip = phpString(address).split('/')[0];
                if (filterIp(ip, { v4: true })) return ip;
            }
        }
        return DaemonFacts.DEFAULT_BRIDGE;
    },

    /** The address to show for a machine, given the one it connected from. */
    address(facts: Facts, current: string | null): string | null {
        if (current === '127.0.0.1' || current === '::1') return current;

        const found = DaemonFacts.publicAddress(facts);
        if (found !== null) return found;

        // Keep a public address learned behind NAT; replace a private one the machine no longer has.
        if (isPublic(current) || (current !== null && addresses(facts, false).includes(current))) return current;

        return DaemonFacts.privateAddress(facts) ?? current;
    },
};

function iterable(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    if (value !== null && typeof value === 'object') return Object.values(value);
    return [];
}

function phpString(value: unknown): string {
    if (value === null || value === undefined || value === false) return '';
    if (value === true) return '1';
    return String(value);
}
