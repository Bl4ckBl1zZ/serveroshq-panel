/**
 * App\Mcp\Install\InstallChecks: the install MCP's checks, run from serveros.com: what a server
 * reported about itself (install.sh --check), its DNS, whether the internet can reach its ports,
 * and whether the finished panel answers.
 *
 * The network checks only look at public addresses, on the panel's own ports, and connect to the
 * address they resolved, so they can't be pointed at anything private.
 *
 * Bound under its PHP class name; a test swaps the network with
 *   app.instance(InstallChecks.KEY, new InstallChecks(resolver, connector, fetcher));
 */
import dns from 'node:dns';
import net from 'node:net';
import { CLOUDFLARE_RANGES } from '@/server/http/middleware/app/TrustCloudflare';
import { CURLOPT_RESOLVE, Http } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { checkIp, filterIp } from '@/server/laravel/ip';
import { Str } from '@/server/laravel/str';

export type Status = 'ok' | 'warn' | 'fail';
export type PortState = 'open' | 'closed' | 'blocked';
export interface Line {
    status: Status;
    text: string;
}
export type Resolver = (host: string) => string[] | Promise<string[]>;
export type Connector = (address: string, port: number) => PortState | Promise<PortState>;
export type Fetcher = (domain: string, address: string) => { status: number | null; error: string | null } | Promise<{ status: number | null; error: string | null }>;

type RawLine = [Status, string];

/** PCRE's \R. */
const LINE_BREAK = new RegExp('\\r\\n|[\\n\\r\\x0B\\f\\x85\\u2028\\u2029]');

export class InstallChecks {
    static readonly phpClass = 'App\\Mcp\\Install\\InstallChecks';
    static readonly KEY = 'App\\Mcp\\Install\\InstallChecks';
    static readonly PORTS = [80, 443, 8443];

    private readonly resolver: Resolver;
    private readonly connector: Connector;
    private readonly fetcher: Fetcher;

    constructor(resolver: Resolver | null = null, connector: Connector | null = null, fetcher: Fetcher | null = null) {
        this.resolver = resolver ?? InstallChecks.lookUp;
        this.connector = connector ?? InstallChecks.connect;
        this.fetcher = fetcher ?? InstallChecks.fetchUp;
    }

    /** Reads install.sh --check's report (key=value lines). */
    static parseReport(report: string): Record<string, string> {
        const facts: Record<string, string> = {};
        for (const line of report.split(LINE_BREAK)) {
            const m = /^([a-z0-9_]+)=(.*)$/.exec(phpTrim(line));
            if (m) facts[m[1]] = phpTrim(m[2]);
        }

        return facts;
    }

    server(report: string, local: boolean): Record<string, unknown> {
        const f = InstallChecks.parseReport(report);
        if (!('os' in f)) {
            return {
                status: 'fail',
                can_install: false,
                needs_person: false,
                server_ip: null,
                already_installed: null,
                lines: [{ status: 'fail', text: 'That isn’t a report from install.sh --check. Run the check command from plan_install and pass everything it printed.' }],
            };
        }

        const lines: RawLine[] = [];
        const installed = (f.installed ?? '') === 'yes';
        const mac = f.os === 'Darwin';

        if (f.os !== 'Linux' && !(local && mac)) {
            lines.push(['fail', mac ? 'This is a Mac. A real install needs a Linux server; on a Mac, install it locally to try it out.' : `ServerOS runs on Linux, and this is ${f.os}.`]);
        } else {
            lines.push(['ok', phpTrim(`${f.distro ?? f.os} on ${f.arch ?? 'an unknown CPU'}`) + '.']);
        }

        const arch = f.arch ?? '';
        if (arch !== '' && !['x86_64', 'amd64', 'aarch64', 'arm64'].includes(arch)) {
            lines.push(['fail', `The ServerOS image runs on x86_64 and ARM64 (aarch64), not ${arch}.`]);
        }

        const cpus = intval(f.cpus);
        const memory = intval(f.memory_mb);
        const disk = intval(f.disk_free_mb);
        if (memory >= 3500 && cpus >= 2) lines.push(['ok', `${cpus} CPUs and ${InstallChecks.gb(memory)} of memory.`]);
        else if (memory >= 1800) {
            lines.push(['warn', `${cpus} ${cpus === 1 ? 'CPU' : 'CPUs'} and ${InstallChecks.gb(memory)} of memory. It runs, but 2 CPUs and 4 GB is the comfortable start, and the first build is slow below that.`]);
        } else lines.push(['fail', `Only ${InstallChecks.gb(memory)} of memory. ServerOS needs at least 2 GB, and 4 GB to be comfortable.`]);

        if (disk >= 20000) lines.push(['ok', `${InstallChecks.gb(disk)} of free disk.`]);
        else if (disk >= 8000) lines.push(['warn', `${InstallChecks.gb(disk)} of free disk. Enough to start; backups and logs grow, so 20 GB is better.`]);
        else lines.push(['fail', `Only ${InstallChecks.gb(disk)} of free disk. ServerOS needs about 8 GB to install, 20 GB to be comfortable.`]);

        const docker = f.docker ?? 'none';
        const root = (f.root ?? '') === 'yes';
        const sudo = (f.sudo ?? '') === 'yes';
        if (docker === 'none' && mac) lines.push(['fail', 'Docker isn’t installed. Install Docker Desktop (docker.com/products/docker-desktop), start it, then check again.']);
        else if (docker === 'none') lines.push(['ok', 'Docker isn’t installed yet. The install adds it.']);
        else if (docker === 'not-running') {
            lines.push(['fail', `Docker is installed but isn’t running. Start it (${mac ? 'open Docker Desktop' : 'sudo systemctl start docker'}) and check again.`]);
        } else if ((f.compose ?? 'none') === 'none') lines.push(['fail', `Docker ${docker} is here, without Compose v2. Install the docker-compose-plugin package.`]);
        else lines.push(['ok', `Docker ${docker} with Compose ${f.compose}.`]);
        if ((f.docker_snap ?? '') === 'yes') {
            lines.push(['warn', 'Docker came from a snap, which can’t read /opt/serveros. Install Docker from get.docker.com instead, or add --dir=/home/you/serveros to the install command.']);
        }

        let needsPerson = false;
        if (!local) {
            if (root || sudo) {
                lines.push(['ok', root ? 'Signed in as root.' : 'sudo works without a password.']);
            } else {
                needsPerson = true;
                lines.push(['warn', 'sudo asks for a password here. Give the person the install command to run themselves in their own terminal, so the password never goes through the chat.']);
            }
        }

        if (installed) {
            lines.push([
                'ok',
                'ServerOS is already installed here' +
                    ((f.installed_domain ?? '') !== '' ? ` for ${f.installed_domain}` : '') +
                    ((f.installed_image ?? '') !== '' ? ` (${f.installed_image})` : '') +
                    '. Running the install again brings it up to date and keeps its settings and data.',
            ]);
        }

        for (const port of InstallChecks.PORTS) {
            const state = f[`port_${port}`] ?? 'free';
            if (state.startsWith('busy') && !installed) {
                const owner = Str.after(state, 'busy:');
                const what = owner !== '' && owner !== state ? ` (${owner})` : '';
                lines.push([
                    'fail',
                    port === 8443
                        ? `Port 8443 is in use${what}. ServerOS’s gateway, where machines connect, needs it.`
                        : `Port ${port} is in use${what}. ServerOS’s web server needs ports 80 and 443 for itself: stop the other web server, or use a server without one.`,
                ]);
            }
        }

        const ip = f.public_ipv4 !== undefined && filterIp(f.public_ipv4) ? f.public_ipv4 : null;
        if (!local) {
            lines.push(
                ip !== null
                    ? ['ok', `Its public address is ${ip}.`]
                    : ['warn', 'It couldn’t find its public address (no IPv4 to the internet?). Look it up in your provider’s dashboard for the DNS records.'],
            );
        }

        const result = InstallChecks.result(lines);

        return {
            status: result.status,
            can_install: result.status !== 'fail',
            needs_person: needsPerson,
            server_ip: ip,
            already_installed: installed ? { domain: f.installed_domain ?? '', image: f.installed_image ?? '' } : null,
            lines: result.lines,
        };
    }

    async dns(domain: string, serverIp: string | null, gatewayHost: string | null = null): Promise<Record<string, unknown>> {
        const lines: RawLine[] = [];
        const target = serverIp ?? 'your server’s address';
        const proxy = gatewayHost === null ? 'DNS only (grey cloud on Cloudflare)' : 'through your Cloudflare Tunnel';
        let records = [
            { type: 'A', name: domain, value: target, proxy },
            { type: 'A', name: `*.${domain}`, value: target, proxy },
        ];

        const found = await this.resolver(domain);
        const wildcard = await this.resolver(`serveros-check-${Str.random(6).toLowerCase()}.${domain}`);

        if (gatewayHost !== null) {
            if (found.length === 0) lines.push(['fail', `${domain} doesn’t point anywhere yet. Add it to the tunnel’s routes in Cloudflare (a published application, service URL http://web:80).`]);
            else if (InstallChecks.onCloudflare(found)) lines.push(['ok', `${domain} goes through Cloudflare.`]);
            else lines.push(['warn', `${domain} points at ${found.join(', ')}, not Cloudflare. Add it to the tunnel’s routes instead.`]);
            lines.push(
                wildcard.length === 0
                    ? ['fail', `*.${domain} doesn’t point anywhere yet. Workspaces open on subdomains, so add *.${domain} to the tunnel too.`]
                    : ['ok', `*.${domain} does too.`],
            );
            const gateway = await this.resolver(gatewayHost);
            if (gateway.length === 0) {
                lines.push(['fail', `${gatewayHost}, where machines connect, doesn’t point anywhere yet. Add an A record for it with the server’s address, DNS only.`]);
            } else if (InstallChecks.onCloudflare(gateway)) {
                lines.push([
                    'fail',
                    `${gatewayHost} is behind Cloudflare’s proxy. Machines connect with their own certificates, which the proxy can’t pass on: set it to DNS only (grey cloud).`,
                ]);
            } else if (serverIp !== null && !gateway.includes(serverIp)) {
                lines.push(['warn', `${gatewayHost} points at ${gateway.join(', ')}, not the server (${serverIp}).`]);
            } else lines.push(['ok', `Machines will connect to ${gatewayHost} (${gateway[0]})`]);
            records = [{ type: 'A', name: gatewayHost, value: target, proxy: 'DNS only (grey cloud)' }];

            const result = InstallChecks.result(lines);

            return { status: result.status, records, lines: result.lines };
        }

        if (found.length === 0) lines.push(['fail', `${domain} doesn’t point anywhere yet. Add an A record for it with ${target} (it can take a few minutes to show up).`]);
        else if (InstallChecks.onCloudflare(found)) {
            lines.push([
                'fail',
                `${domain} is behind Cloudflare’s proxy (orange cloud). Let’s Encrypt can’t make the certificate through it, and machines can’t connect to port 8443 through it. Set it to DNS only (grey cloud).`,
            ]);
        } else if (serverIp === null || found.includes(serverIp)) lines.push(['ok', `${domain} points at ${found.join(', ')}.`]);
        else lines.push(['fail', `${domain} points at ${found.join(', ')}, not the server (${serverIp}). Change its A record to ${serverIp}.`]);

        if (wildcard.length === 0) {
            lines.push(['fail', `*.${domain} doesn’t point anywhere yet. Workspaces open on subdomains (acme.${domain}), so add an A record for *.${domain} with ${target} too.`]);
        } else if (InstallChecks.onCloudflare(wildcard)) lines.push(['fail', `*.${domain} is behind Cloudflare’s proxy (orange cloud). Set it to DNS only (grey cloud).`]);
        else if (serverIp === null || wildcard.includes(serverIp)) lines.push(['ok', `*.${domain} does too, so workspaces will open.`]);
        else lines.push(['fail', `*.${domain} points at ${wildcard.join(', ')}, not the server (${serverIp}).`]);

        const result = InstallChecks.result(lines);

        return { status: result.status, records, lines: result.lines };
    }

    /**
     * Whether the internet can reach the server's ports, from serveros.com. Before the install
     * nothing listens on them, so "closed" (refused) is good news: the firewall lets it through.
     * "blocked" means no answer.
     */
    async ports(host: string, installed = false): Promise<Record<string, unknown>> {
        const address = await this.publicAddress(host);
        if (address === null) {
            return { status: 'fail', address: null, ports: [], lines: [{ status: 'fail', text: `${host} doesn’t lead to a public address, so it can’t be checked from the internet.` }] };
        }

        const lines: RawLine[] = [];
        const states: Record<string, PortState> = {};
        for (const port of InstallChecks.PORTS) {
            const state = await this.connector(address, port);
            states[port] = state;
            const what = port === 8443 ? 'where machines connect' : port === 80 ? 'for Let’s Encrypt' : 'for the panel';
            if (state === 'open') lines.push(['ok', `Port ${port} (${what}) answers.`]);
            else if (state === 'closed') {
                lines.push(
                    installed
                        ? ['fail', `Port ${port} (${what}) gets through the firewall, but nothing answers on it. Is ServerOS running? (serveros-panel status)`]
                        : ['ok', `Port ${port} (${what}) gets through the firewall.`],
                );
            } else {
                lines.push([
                    'fail',
                    `Port ${port} (${what}) gets no answer from the internet. Open it in the server’s firewall (sudo ufw allow ${port}/tcp) and in your provider’s firewall, if it has one.`,
                ]);
            }
        }

        const result = InstallChecks.result(lines);

        return { status: result.status, address, ports: states, lines: result.lines };
    }

    /** Whether a finished install answers: its health check over HTTPS, and the gateway's port. */
    async panel(domain: string): Promise<Record<string, unknown>> {
        const url = `https://${domain}`;
        const address = await this.publicAddress(domain);
        if (address === null) {
            return { status: 'fail', url, lines: [{ status: 'fail', text: `${domain} doesn’t point at a public address yet, so the panel can’t be reached.` }] };
        }

        const lines: RawLine[] = [];
        const up = await this.fetcher(domain, address);
        const error = String(up.error ?? '');
        if (up.status === 200) lines.push(['ok', `The panel answers at ${url}, with a valid certificate.`]);
        else if (up.status !== null) lines.push(['fail', `${url}/up answered ${up.status}. See what the panel says: serveros-panel logs web`]);
        else if (error.includes('SSL') || error.includes('certificate')) {
            lines.push([
                'warn',
                `${url} answers, but its certificate isn’t ready. The first visit asks Let’s Encrypt for it, which takes a few seconds: check again in a minute. If it stays like this, port 80 has to be reachable and ${domain} must not be behind Cloudflare’s proxy.`,
            ]);
        } else lines.push(['fail', `${url} doesn’t answer (${error}). Is it running (serveros-panel status), and are ports 80 and 443 open?`]);

        const gateway = await this.connector(address, 8443);
        lines.push(
            gateway === 'open'
                ? ['ok', 'The gateway answers on port 8443, so machines can connect.']
                : ['fail', 'Nothing answers on port 8443, where machines connect. Open it in the firewall, and check the gateway: serveros-panel logs gateway'],
        );

        const result = InstallChecks.result(lines);

        return { status: result.status, url, lines: result.lines };
    }

    static publicIp(ip: string): boolean {
        // The IPv6 ranges can wrap an IPv4 address (NAT64, 6to4, IPv4-compatible), or are multicast.
        return (
            filterIp(ip, { noPriv: true, noRes: true }) &&
            !checkIp(ip, ['100.64.0.0/10', '192.0.0.0/24', '198.18.0.0/15', '64:ff9b::/96', '64:ff9b:1::/48', '2002::/16', '::/96', 'ff00::/8'])
        );
    }

    private async publicAddress(host: string): Promise<string | null> {
        const addresses = filterIp(host) ? [host] : await this.resolver(host);
        for (const address of addresses) {
            if (InstallChecks.publicIp(address)) return address;
        }

        return null;
    }

    private static onCloudflare(addresses: string[]): boolean {
        return addresses.length > 0 && checkIp(addresses[0], CLOUDFLARE_RANGES);
    }

    /** rtrim(rtrim(number_format($mb / 1024, 1), '0'), '.').' GB', or "$mb MB". */
    private static gb(mb: number): string {
        if (mb < 1024) return `${mb} MB`;
        const [whole, fraction] = (Math.round((mb / 1024) * 10) / 10).toFixed(1).split('.');
        const formatted = `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction}`;

        return `${formatted.replace(/0+$/, '').replace(/\.+$/, '')} GB`;
    }

    /** gethostbynamel() and the AAAA records. */
    private static async lookUp(host: string): Promise<string[]> {
        const v4 = await dns.promises.lookup(host, { family: 4, all: true }).then(
            (found) => found.map((a) => a.address),
            () => [] as string[],
        );
        const v6 = await dns.promises.resolve6(host).catch(() => [] as string[]);

        return [...new Set([...v4, ...v6])];
    }

    private static connect(address: string, port: number): Promise<PortState> {
        return new Promise((resolve) => {
            const socket = net.connect({ host: address, port, timeout: 3000 });
            const done = (state: PortState) => {
                socket.destroy();
                resolve(state);
            };
            socket.once('connect', () => done('open'));
            socket.once('timeout', () => done('blocked'));
            socket.once('error', (e: NodeJS.ErrnoException) => done(e.code === 'ECONNREFUSED' || /refused/i.test(e.message) ? 'closed' : 'blocked'));
        });
    }

    private static async fetchUp(domain: string, address: string): Promise<{ status: number | null; error: string | null }> {
        try {
            const response = await Http.timeout(8)
                .withoutRedirecting()
                .withOptions({ curl: { [CURLOPT_RESOLVE]: [`${domain}:443:${address.includes(':') ? `[${address}]` : address}`] } })
                .get(`https://${domain}/up`);

            return { status: response.status(), error: null };
        } catch (e) {
            return { status: null, error: Str.limit(e instanceof Error ? e.message : String(e), 160) };
        }
    }

    private static result(lines: RawLine[]): { status: Status; lines: Line[] } {
        const statuses = lines.map((line) => line[0]);
        const status: Status = statuses.includes('fail') ? 'fail' : statuses.includes('warn') ? 'warn' : 'ok';

        return { status, lines: lines.map(([s, text]) => ({ status: s, text })) };
    }
}

/** The bound instance (app()->make(InstallChecks::class)). */
export function installChecks(): InstallChecks {
    return app.bound(InstallChecks.KEY) ? app.make<InstallChecks>(InstallChecks.KEY) : new InstallChecks();
}

/** PHP trim(). */
function phpTrim(s: string): string {
    return s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
}

/** (int) cast of a numeric-leading string. */
function intval(value: string | undefined): number {
    const m = /^\s*[+-]?\d+/.exec(value ?? '');
    return m === null ? 0 : Number.parseInt(m[0], 10);
}
