/**
 * App\Support\Firewall (app/Support/Firewall.php): what a machine's firewall
 * report and listeners say about its open ports.
 */
import type { Machine } from '@/server/models/Machine';
import { boolval, intval, rtrim, strval, trim } from '@/server/laravel/php';
import { filterIp } from '@/server/laravel/validation/support';

type Bag = Record<string, unknown>;

export interface FirewallPort {
    port: number;
    proto: string;
    process: string | null;
    exposure: string | null;
    because: string | null;
    what: string | null;
    ssh: boolean;
}

export interface FirewallView {
    supported: boolean;
    backend: unknown;
    installed: boolean;
    active: boolean;
    defaultIncoming: unknown;
    unavailable: string | null;
    ports: FirewallPort[];
    rules: { verdict: string; ports: string; proto: unknown; source: unknown; ipv6: boolean; managed: boolean; opaque: boolean; text: string }[];
    unreadable: number;
    notes: string[];
    presets: { label: string; port: number; proto: string }[];
}

/** A PHP array's values (a JSON list or object). */
function values(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    if (value !== null && typeof value === 'object') return Object.values(value);
    return [];
}

function isArray(value: unknown): value is Bag {
    return value !== null && typeof value === 'object';
}

/** PHP basename(). */
function basename(path: string): string {
    const trimmed = path.replace(/\/+$/, '');
    if (trimmed === '') return '';
    return trimmed.slice(trimmed.lastIndexOf('/') + 1);
}

/** PHP strnatcmp() for the "port/proto" keys. */
export function strnatcmp(a: string, b: string): number {
    const chunks = (s: string) => s.match(/\d+|\D+/g) ?? [];
    const x = chunks(a);
    const y = chunks(b);
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
        const p = x[i];
        const q = y[i];
        if (/^\d/.test(p) && /^\d/.test(q)) {
            const diff = Number(p) - Number(q);
            if (diff !== 0) return diff < 0 ? -1 : 1;
        } else if (p !== q) {
            return p < q ? -1 : 1;
        }
    }
    return x.length === y.length ? 0 : x.length < y.length ? -1 : 1;
}

function ip2long(address: string): number {
    return address.split('.').reduce((sum, part) => sum * 256 + Number(part), 0);
}

export class Firewall {
    static readonly SENSITIVE_PORTS: Record<number, string> = {
        2375: 'Docker API (unencrypted)',
        2376: 'Docker API',
        3306: 'MySQL',
        5432: 'PostgreSQL',
        5984: 'CouchDB',
        6379: 'Redis',
        8086: 'InfluxDB',
        8123: 'ClickHouse',
        9200: 'Elasticsearch',
        11211: 'Memcached',
        15672: 'RabbitMQ admin',
        27017: 'MongoDB',
    };

    static readonly SENSITIVE_PROCESSES: Record<string, string> = {
        mysqld: 'MySQL',
        mariadbd: 'MariaDB',
        postgres: 'PostgreSQL',
        'redis-server': 'Redis',
        mongod: 'MongoDB',
        memcached: 'Memcached',
        clickhouse: 'ClickHouse',
    };

    static readonly PRESETS = [
        { label: 'SSH', port: 22, proto: 'tcp' },
        { label: 'HTTP', port: 80, proto: 'tcp' },
        { label: 'HTTPS', port: 443, proto: 'tcp' },
    ];

    static readonly REACHABLE: (string | null)[] = ['open', 'docker', 'unknown', null];

    static report(machine: Machine): Bag | null {
        const report = (machine.inventory as Bag | null)?.firewall ?? null;
        return isArray(report) ? report : null;
    }

    static view(machine: Machine): FirewallView | null {
        if (machine.inventory == null) return null;
        const report = Firewall.report(machine);
        const inventory = machine.inventory as Bag;

        const exposures: Record<string, Bag> = {};
        for (const port of values(report?.ports ?? [])) {
            if (isArray(port)) exposures[`${intval(port.port ?? 0)}/${strval(port.proto ?? 'tcp')}`] = port;
        }

        const ports: Record<string, FirewallPort> = {};
        const internal = Firewall.bridgeAddresses(machine);
        for (const listener of values(inventory.listeners ?? [])) {
            if (!isArray(listener) || !Firewall.isPublic(strval(listener.address ?? ''), internal)) continue;
            const port = intval(listener.port ?? 0);
            const proto = rtrim(strval(listener.proto ?? 'tcp'), '6');
            const key = `${port}/${proto}`;
            const base = basename(strval(listener.exe ?? ''));
            const process = base === '' || base === '0' ? null : base;
            if (key in ports) {
                ports[key].process ??= process;
                continue;
            }
            ports[key] = {
                port,
                proto,
                process,
                exposure: (exposures[key]?.exposure as string | undefined) ?? null,
                because: (exposures[key]?.because as string | undefined) ?? null,
                what: Firewall.sensitive(port, strval(process)) ?? Firewall.sensitiveInContainer(strval(listener.cmdline ?? '')),
                ssh: Firewall.isSsh(port, strval(process)),
            };
        }
        const sorted = Object.keys(ports)
            .sort(strnatcmp)
            .map((key) => ports[key]);

        const unavailable = Firewall.unavailable(report);
        return {
            supported: report !== null,
            backend: report?.backend ?? null,
            installed: boolval(report?.installed ?? false),
            active: boolval(report?.active ?? false),
            defaultIncoming: report?.default_incoming ?? null,
            unavailable,
            ports: sorted,
            rules: values(report?.rules ?? [])
                .filter(isArray)
                .map((rule) => ({
                    verdict: strval(rule.verdict ?? 'allow'),
                    ports: Firewall.portsText(rule.ports ?? []),
                    proto: rule.proto ?? null,
                    source: rule.source ?? null,
                    ipv6: boolval(rule.ipv6 ?? false),
                    managed: boolval(rule.managed ?? false),
                    opaque: boolval(rule.opaque ?? false),
                    text: strval(rule.text ?? ''),
                })),
            unreadable: intval(report?.unreadable ?? 0),
            notes: unavailable === null ? values(report?.notes ?? []).filter((note): note is string => typeof note === 'string') : [],
            presets: Firewall.PRESETS.map((preset) => ({ ...preset })),
        };
    }

    static unavailable(report: Bag | null): string | null {
        const backend = strval(report?.backend ?? '');
        if (report === null) return 'This machine’s daemon doesn’t report its firewall yet. Update it with “sudo serverosd update” to open and close ports from here.';
        if (backend === 'none') return 'No firewall is set for ServerOS to use on this machine. Set firewall to ufw, nftables or iptables in /etc/serveros/daemon.toml.';
        if (!boolval(report.installed ?? false)) return `${backend} isn’t installed on this machine, so nothing can close a port.`;
        if (!boolval(report.active ?? false)) return `${backend} is installed but turned off, so it isn’t blocking anything. Turn it on on the machine, after allowing SSH.`;
        return null;
    }

    static refuseClose(machine: Machine, port: number, proto: string): string | null {
        const reason = Firewall.unavailable(Firewall.report(machine));
        if (reason !== null) return reason;

        const listening = (Firewall.view(machine)?.ports ?? []).find((p) => p.port === port && p.proto === proto) ?? null;
        if (port === 22 || (listening?.ssh ?? false)) {
            return `Port ${port} is SSH. Closing it could lock everyone out of ${machine.name}, so ServerOS won’t.`;
        }
        if ((listening?.exposure ?? null) === 'docker') {
            return `Port ${port} is published by a Docker container, and Docker’s rules come before the firewall’s. Publish it on 127.0.0.1 instead (“127.0.0.1:${port}:” and the container’s port, in the compose file’s ports) and redeploy.`;
        }
        return null;
    }

    static exposedDatabases(machine: Machine, view: { ports: FirewallPort[] } | null = null): { port: number; proto: string; what: string; exposure: string | null }[] {
        const exposed: { port: number; proto: string; what: string; exposure: string | null }[] = [];
        for (const p of (view ?? Firewall.view(machine))?.ports ?? []) {
            if (p.what !== null && Firewall.REACHABLE.includes(p.exposure)) {
                exposed.push({ port: p.port, proto: p.proto, what: p.what, exposure: p.exposure });
            }
        }
        return exposed;
    }

    static sensitive(port: number, process: string): string | null {
        if (port in Firewall.SENSITIVE_PORTS) return Firewall.SENSITIVE_PORTS[port];
        for (const [name, what] of Object.entries(Firewall.SENSITIVE_PROCESSES)) {
            if (process !== '' && process.includes(name)) return what;
        }
        return null;
    }

    static isPublic(address: string, internal: string[] = []): boolean {
        let addr = trim(address, '[]').toLowerCase();
        addr = addr.split('%')[0];
        if (addr.startsWith('::ffff:') && filterIp(addr.slice(7), 'ipv4')) addr = addr.slice(7);
        if (['0.0.0.0', '::', '*'].includes(addr)) return true;
        if (addr === '' || addr === 'localhost' || !filterIp(addr)) return false;
        if (internal.includes(addr)) return false;
        if (filterIp(addr, 'ipv4')) {
            const long = ip2long(addr);
            const masked = (mask: number) => (long & mask) >>> 0;
            return !(masked(0xff000000) === ip2long('127.0.0.0') || masked(0xffff0000) === ip2long('169.254.0.0') || masked(0xffc00000) === ip2long('100.64.0.0'));
        }
        return !(addr === '::1' || addr.startsWith('fe8') || addr.startsWith('fe9') || addr.startsWith('fea') || addr.startsWith('feb'));
    }

    private static sensitiveInContainer(cmdline: string): string | null {
        const m = /-container-port\s+(\d+)/.exec(cmdline);
        if (!cmdline.includes('docker-proxy') || !m) return null;
        return Firewall.SENSITIVE_PORTS[intval(m[1])] ?? null;
    }

    static bridgeAddresses(machine: Machine): string[] {
        const addresses: string[] = [];
        for (const iface of values((machine.facts as Bag | null)?.interfaces ?? [])) {
            const name = strval((iface as Bag | null)?.name ?? '');
            if (name !== 'docker0' && !name.startsWith('br-')) continue;
            const list = (iface as Bag).addresses ?? [];
            for (const address of Array.isArray(list) || isArray(list) ? values(list) : [list]) {
                addresses.push(strval(address).split('/')[0]);
            }
        }
        return addresses;
    }

    private static isSsh(port: number, process: string): boolean {
        return port === 22 || process.startsWith('sshd');
    }

    private static portsText(ranges: unknown): string {
        const parts = values(ranges)
            .filter(isArray)
            .map((range) => {
                const start = intval(range.start ?? 0);
                const end = intval(range.end ?? start);
                return start === end ? String(start) : `${start}-${end}`;
            });
        return parts.length === 0 ? 'any' : parts.join(', ');
    }
}
