/**
 * App\Support\Install\AddressCheck (app/Support/Install/AddressCheck.php): whether the address
 * the installer is given points at this server (or, behind a Cloudflare Tunnel, comes through
 * it), in a few plain lines.
 *
 * Bound in the container under the PHP class name, so a test can give it its own DNS.
 */
import dns from 'node:dns/promises';
import os from 'node:os';
import type { Request } from '@/server/http/Request';
import { CLOUDFLARE_RANGES } from '@/server/http/middleware/app/TrustCloudflare';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { checkIp, filterIp } from '@/server/laravel/ip';

export type CheckStatus = 'ok' | 'warn' | 'fail';
export type Resolver = (host: string) => string[] | Promise<string[]>;

export interface AddressResult {
    status: CheckStatus;
    lines: { status: CheckStatus; text: string }[];
}

type Line = [CheckStatus, string];

export class AddressCheck {
    static phpClass = 'App\\Support\\Install\\AddressCheck';

    private readonly resolver: Resolver;

    constructor(resolver: Resolver | null = null) {
        this.resolver = resolver ?? AddressCheck.lookUp;
    }

    static make(): AddressCheck {
        return app.make<AddressCheck>(AddressCheck.phpClass, () => new AddressCheck());
    }

    async check(given: string, request: Request): Promise<AddressResult> {
        const host = given.toLowerCase();

        if (host === 'localhost' || host.endsWith('.localhost')) {
            return AddressCheck.result([['ok', `${host} always points at the computer you’re on, so this works for trying it out.`]]);
        }
        if (filterIp(host)) {
            return AddressCheck.result([['warn', 'That’s an IP address. It works, but a domain is easier to keep when you move to another server.']]);
        }

        if (config('serveros.tunnel') === 'cloudflare') {
            return AddressCheck.result(await this.throughTunnel(host, request));
        }

        const found = await this.resolver(host);
        if (found.length === 0) {
            return AddressCheck.result([['fail', `${host} doesn’t point anywhere yet. Add an A record for it with this server’s address (it can take a few minutes to show up).`]]);
        }

        const ours = AddressCheck.serverAddresses(request);
        const lines: Line[] = [];
        if (request.getHost() === host || found.some((address) => ours.includes(address))) {
            lines.push(['ok', `${host} points at this server.`]);
        } else {
            lines.push(['warn', `${host} points at ${found.join(', ')}. Make sure that’s this server.`]);
        }

        return AddressCheck.result(lines);
    }

    /**
     * Behind a Cloudflare Tunnel: the panel's names are on Cloudflare, and machines reach the
     * gateway on a name of its own that isn't, since they connect with their own certificates,
     * which Cloudflare's proxy can't pass on.
     */
    private async throughTunnel(host: string, request: Request): Promise<Line[]> {
        const found = await this.resolver(host);
        const lines: Line[] = [
            found.length === 0
                ? ['fail', `${host} doesn’t point anywhere yet. Add it to your tunnel in Cloudflare (Routes, a published application with the service URL http://web:80).`]
                : request.getHost() === host || AddressCheck.onCloudflare(found)
                  ? ['ok', `${host} comes through your Cloudflare Tunnel.`]
                  : ['warn', `${host} points at ${found.join(', ')}, not Cloudflare. Add it to your tunnel’s routes instead.`],
        ];

        const gateway = AddressCheck.hostOf(String(config('daemon.gateway_host') ?? ''));
        if (gateway === '' || gateway === host) {
            lines.push([
                'fail',
                'Machines can’t connect through the tunnel. Give the gateway a name of its own that points straight at this server, like gateway.' + host + ' (SERVEROS_GATEWAY_HOST in .env).',
            ]);

            return lines;
        }
        const direct = await this.resolver(gateway);
        lines.push(
            direct.length === 0
                ? ['warn', `${gateway}, where machines connect, doesn’t point anywhere yet. Add an A record for it with this server’s address, DNS only.`]
                : AddressCheck.onCloudflare(direct)
                  ? ['fail', `${gateway} is behind Cloudflare’s proxy, which machines can’t connect through. Set its record to DNS only (grey cloud), pointing at this server.`]
                  : ['ok', `Machines connect to ${gateway} (${direct[0]}). Keep port 8443 open to them.`],
        );

        return lines;
    }

    /** parse_url('tls://'.$value, PHP_URL_HOST), lowercased. */
    private static hostOf(value: string): string {
        try {
            return new URL('tls://' + value).hostname.replace(/^\[|\]$/g, '').toLowerCase();
        } catch {
            return '';
        }
    }

    private static onCloudflare(addresses: string[]): boolean {
        return addresses.length > 0 && checkIp(addresses[0]!, CLOUDFLARE_RANGES);
    }

    /** $_SERVER['SERVER_ADDR'] and the host visited: this process has its interfaces' addresses instead. */
    private static serverAddresses(request: Request): string[] {
        const local = Object.values(os.networkInterfaces())
            .flat()
            .map((info) => info?.address ?? '');

        return [...local, request.getHost()].filter((address) => address !== '' && filterIp(address));
    }

    /** gethostbynamel() and the AAAA records. */
    private static async lookUp(host: string): Promise<string[]> {
        const v4 = (await dns.lookup(host, { all: true, family: 4 }).catch(() => [])).map((found) => found.address);
        const v6 = await dns.resolve6(host).catch(() => [] as string[]);

        return [...new Set([...v4, ...v6])];
    }

    private static result(lines: Line[]): AddressResult {
        const statuses = lines.map((line) => line[0]);
        const status: CheckStatus = statuses.includes('fail') ? 'fail' : statuses.includes('warn') ? 'warn' : 'ok';

        return { status, lines: lines.map(([s, text]) => ({ status: s, text })) };
    }
}
