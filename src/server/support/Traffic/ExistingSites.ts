/**
 * App\Support\Traffic\ExistingSites: the sites the machine's own web servers
 * serve (nginx, Apache, Caddy, Traefik, and log files set by hand), as the
 * daemon reports them with telemetry and the machine keeps them ({at, sites}).
 *
 * Ported in full (available, forService, state and updateNote by apps-deploy).
 */
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import type { Machine } from '@/server/models/Machine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';

export interface Site {
    site: string;
    server: string;
    names: string[];
    logs: string[];
    timed: boolean;
    shared: boolean;
    copy: boolean;
    configs: string[];
    ports: number[];
    container: string | null;
    apps: string[];
    catchAll: boolean;
    roots: string[];
    sockets: string[];
    unlogged: string | null;
    editable: boolean;
    manual: boolean;
}

type Service = Record<string, unknown>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** PHP array_values() of a list or a map. */
function values(v: unknown): unknown[] {
    if (Array.isArray(v)) return v;
    if (isRecord(v)) return Object.values(v);
    return [];
}

/** mb_strcut($s, 0, $bytes): at most `bytes` UTF-8 bytes, never splitting a character. */
function strcut(s: string, bytes: number): string {
    const buf = Buffer.from(s, 'utf8');
    if (buf.length <= bytes) return s;
    let end = bytes;
    while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
    return buf.subarray(0, end).toString('utf8');
}

/** basename() for the paths the daemon sends. */
function basename(path: string): string {
    const trimmed = path.replace(/\/+$/, '');
    return trimmed.slice(trimmed.lastIndexOf('/') + 1);
}

export class ExistingSites {
    static readonly SERVERS: Record<string, string> = { nginx: 'nginx', apache: 'Apache', caddy: 'Caddy', traefik: 'Traefik', log: 'Log file' };

    private static readonly MAX_SITES = 300;

    private static readonly MAX_LIST = 50;

    /** Folders too broad to tie an app to a site by: everything's under them. */
    private static readonly BROAD = ['', '/', '/root', '/home', '/var', '/var/www', '/srv', '/opt', '/usr', '/usr/local', '/tmp', '/app', '/data'];

    /** Whether the machine's daemon counts these sites at all. */
    static available(machine: Machine): boolean {
        return DaemonJobQueue.canCountExistingSites(machine);
    }

    /** The sites a service's page shows: a web server's own sites, or the sites that pass requests on to an app. */
    static forService(machine: Machine, service: Service): { serves: boolean; sites: Site[] } {
        if (typeof service.app === 'string') return { serves: false, sites: [] };
        if (!ExistingSites.available(machine)) return { serves: ExistingSites.serverOf(service) !== null, sites: [] };
        const all = ExistingSites.all(machine);
        const own = all.filter((site) => ExistingSites.serves(service, site));
        if (own.length > 0) return { serves: true, sites: own };
        const tied = all.filter((site) => ExistingSites.ties(service, site));

        return { serves: tied.length === 0 && ExistingSites.serverOf(service) !== null, sites: tied };
    }

    /** What a page needs to show one site's traffic, without the numbers. */
    static async state(machine: Machine, site: Site): Promise<{ site: string; domain: string | null; collecting: boolean; blocked: string | null; existing: Record<string, unknown> }> {
        const { TrafficSwitch } = await import('./TrafficSwitch');
        const current = DaemonJobQueue.canCountAnySite(machine);

        return {
            site: site.site,
            domain: site.catchAll ? null : (site.names[0] ?? null),
            collecting: await TrafficSwitch.on(machine),
            blocked: await TrafficSwitch.blocked(machine),
            existing: {
                server: ExistingSites.SERVERS[site.server],
                names: site.names,
                logs: site.logs,
                configs: site.configs,
                timed: site.timed,
                shared: site.shared,
                copy: site.copy,
                container: site.container,
                apps: site.apps,
                catchAll: site.catchAll,
                unlogged: site.unlogged,
                editable: site.editable,
                manual: site.manual,
                // ServerOS can start, stop or time this site's log.
                canChange: site.editable && (current || (['nginx', 'apache'].includes(site.server) && site.unlogged === null)),
                update: current ? null : ExistingSites.updateNote(machine),
            },
        };
    }

    /** What to do to count every kind of site, when the daemon is too old for it. */
    static updateNote(machine: Machine): string | null {
        if (DaemonJobQueue.canCountAnySite(machine)) return null;

        return __('Update the ServerOS daemon on :name to :version or later to count sites Caddy, Traefik and containers serve, and to start a log for a site that writes none.', {
            name: machine.name,
            version: 'v' + String(config('daemon.any_site_traffic_since') ?? ''),
        });
    }

    /** A reported list, cleaned up for keeping on the machine. */
    static stored(reported: unknown[] | Record<string, unknown>): { at: number; sites: Site[] } {
        const sites = new Map<string, Site>();
        for (const site of values(reported).slice(0, ExistingSites.MAX_SITES)) {
            const clean = ExistingSites.clean(site);
            // PHP keeps a repeated key where it first appeared.
            if (clean !== null) sites.set(clean.site, clean);
        }
        return { at: now().getTimestamp(), sites: [...sites.values()] };
    }

    private static clean(site: unknown): Site | null {
        if (!isRecord(site) || typeof site.site !== 'string' || typeof site.server !== 'string') return null;
        const key = site.site;
        const server = site.server;
        const pattern = server === 'log' ? /^log\.[A-Za-z0-9_.-]+$/ : /^(nginx|apache|caddy|traefik)(-[a-z0-9-]+)?\.[A-Za-z0-9_.-]+$/;
        if (!Object.hasOwn(ExistingSites.SERVERS, server) || Buffer.byteLength(key) > 120 || !pattern.test(key) || (server !== 'log' && !key.startsWith(server))) {
            return null;
        }
        const strings = (list: unknown, length: number): string[] =>
            Array.isArray(list) || isRecord(list)
                ? values(list)
                      .slice(0, ExistingSites.MAX_LIST)
                      .filter((s): s is string => typeof s === 'string' && s !== '')
                      .map((s) => strcut(s, length))
                : [];
        const container = typeof site.container === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(site.container) ? site.container : null;
        const unlogged = site.unlogged === 'off' || site.unlogged === 'elsewhere' ? site.unlogged : null;

        return {
            site: key,
            server,
            names: strings(site.names, 253),
            logs: strings(site.logs, 500),
            timed: site.timed === true,
            shared: site.shared === true,
            copy: site.copy === true,
            configs: strings(site.configs, 500),
            ports: Array.isArray(site.upstream_ports) || isRecord(site.upstream_ports)
                ? values(site.upstream_ports)
                      .slice(0, ExistingSites.MAX_LIST)
                      .filter((p): p is number => isInt(p) && p > 0 && p < 65536)
                : [],
            container,
            apps: strings(site.upstream_containers, 128),
            catchAll: site.catch_all === true,
            roots: strings(site.roots, 500),
            sockets: strings(site.sockets, 500),
            unlogged,
            // Daemons before these sites said nothing, and changed only host nginx and Apache.
            editable: Object.hasOwn(site, 'editable') || unlogged !== null || container !== null ? site.editable === true : server === 'nginx' || server === 'apache',
            manual: site.manual === true,
        };
    }

    /** The machine's sites, as last reported. */
    static all(machine: Machine): Site[] {
        const sites = (machine.traffic_sites as Record<string, unknown> | null)?.sites ?? null;
        if (!Array.isArray(sites) && !isRecord(sites)) return [];

        // Kept as stored() wrote them; read through clean() all the same.
        return values(sites)
            .map((s) => {
                const site = s as Record<string, unknown>;
                return ExistingSites.clean({
                    ...site,
                    upstream_ports: site.ports ?? [],
                    upstream_containers: site.apps ?? [],
                    catch_all: site.catchAll ?? false,
                });
            })
            .filter((s): s is Site => s !== null);
    }

    static find(machine: Machine, key: string): Site | null {
        return ExistingSites.all(machine).find((site) => site.site === key) ?? null;
    }

    /** Which web server a service is, when it's one ServerOS counts sites for. */
    static serverOf(service: Service): string | null {
        const details = isRecord(service.details) ? service.details : {};
        const text = [service.key, service.name, service.found, details.image]
            .filter((v): v is string => typeof v === 'string' && v !== '')
            .join(' ')
            .toLowerCase();
        if (text.includes('nginx') || text.includes('openresty')) return 'nginx';
        if (text.includes('apache') || text.includes('httpd')) return 'apache';
        if (text.includes('caddy')) return 'caddy';
        if (text.includes('traefik')) return 'traefik';
        return null;
    }

    /** The container a service is, by name, when it's one. */
    static containerOf(service: Service): string | null {
        if (!['docker', 'compose'].includes(service.manager as string) && !String(service.key ?? '').startsWith('docker:')) return null;
        const name = String(service.name ?? '').replace(/^\/+/, '');
        return name === '' ? null : name;
    }

    /** Whether a site is the service's own: the web server that serves it. */
    static serves(service: Service, site: Site): boolean {
        const container = ExistingSites.containerOf(service);
        if (container !== null && site.container === container) return true;
        return site.container === null && container === null && ExistingSites.serverOf(service) === site.server;
    }

    /**
     * Whether a site passes its requests on to the service: the site's root is
     * in the service's folder, the site proxies to a port it listens on or a
     * socket it is (php-fpm), a router sends to its container, or the site is a
     * log file set by hand for it.
     */
    static ties(service: Service, site: Site): boolean {
        const raw = service.ports ?? [];
        const ports = (Array.isArray(raw) || isRecord(raw) ? values(raw) : [raw]).filter(isInt);
        if (ports.length > 0 && site.ports.some((p) => ports.includes(p))) return true;
        const container = ExistingSites.containerOf(service);
        if (container !== null && site.apps.includes(container)) return true;
        const name = String(service.name ?? '');
        if (site.manual && name !== '' && (site.names[0] ?? null) === name) return true;
        const cwd = String(service.working_dir ?? '').replace(/\/+$/, '');
        if (site.container === null && !ExistingSites.BROAD.includes(cwd) && cwd.startsWith('/')) {
            for (const raw of site.roots) {
                const root = raw.replace(/\/+$/, '');
                if (root === cwd || root.startsWith(`${cwd}/`)) return true;
            }
        }
        // php8.4-fpm serves /run/php/php8.4-fpm.sock (and its other pools').
        const unit = String(service.key ?? name)
            .replace(/^systemd:/, '')
            .replace(/\.service$/, '');
        if (unit !== '' && unit.length >= 3) {
            for (const socket of site.sockets) {
                if (basename(socket).startsWith(`${unit}.`) || basename(socket).startsWith(`${unit}-`)) return true;
            }
        }
        return false;
    }

    /** The key of the machine's service for a web server (in a container, when it runs in one). */
    static serviceKey(machine: Machine, server: string, container: string | null = null): string | null {
        let found: string | null = null;
        for (const service of values(machine.inventory?.services)) {
            if (!isRecord(service) || typeof service.key !== 'string') continue;
            if (container !== null) {
                if (ExistingSites.containerOf(service) === container) return service.key;
                continue;
            }
            if (ExistingSites.serverOf(service) !== server || ExistingSites.containerOf(service) !== null) continue;
            if (service.kind === 'web_server' || found === null) found = service.key;
        }
        return found;
    }

    /** The page that shows a site: its web server's Traffic tab, or the app's for a file set by hand. */
    static url(machine: Machine, site: Site): string | null {
        let key: string | null = null;
        if (site.manual) {
            for (const service of values(machine.inventory?.services)) {
                if (isRecord(service) && typeof service.key === 'string' && ExistingSites.ties(service, site)) {
                    key = service.key;
                    break;
                }
            }
        } else {
            key = ExistingSites.serviceKey(machine, site.server, site.container);
        }
        return key === null ? null : `/machines/${machine.id}/services/${key}/traffic?site=${encodeURIComponent(site.site).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
    }

    /** How a site is named in lists: its first name, or what it is. */
    static label(site: Site): string {
        if (site.shared) {
            const file = basename(site.logs[0] ?? 'access.log');
            return __(':file (:count sites)', { file, count: String(site.names.length) });
        }
        if (site.catchAll) return __('All other hosts');
        return site.names[0] ?? __('Default site');
    }

    /** Where a site's web server is, in words: "Caddy", "nginx in web". */
    static where(site: Site): string {
        const server = ExistingSites.SERVERS[site.server];
        if (site.container === null) return server;
        return __(':server in :container', { server, container: site.container });
    }
}
