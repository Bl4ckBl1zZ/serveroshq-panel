/**
 * App\Support\Monitors\MonitorProbe: checks monitors. HTTP ones in one pool, pinned to
 * the address HostResolver allowed (no SSRF through DNS), TCP ones by connecting, and an
 * https monitor's certificate by reading it.
 *
 *   const results = await MonitorProbe.make().check(monitors);   // { [monitorId]: ProbeResult }
 */
import dns from 'node:dns';
import net from 'node:net';
import tls from 'node:tls';
import { CURLOPT_RESOLVE, Http, Response } from '@/server/httpClient';
import { Carbon } from '@/server/laravel/carbon';
import { app } from '@/server/laravel/container';
import { filterIp } from '@/server/laravel/ip';
import type { Monitor } from '@/server/models/Monitor';
import { parseUrl } from '../Integrations/php';
import { type HostResolver, hostResolver } from './HostResolver';
import { ProbeResult } from './ProbeResult';

export class MonitorProbe {
    static readonly KEY = 'App\\Support\\Monitors\\MonitorProbe';

    static readonly USER_AGENT = 'ServerOS-Monitor/1.0 (+https://serveros.com)';

    constructor(private readonly resolver: HostResolver = hostResolver()) {}

    static make(): MonitorProbe {
        return app.make<MonitorProbe>(MonitorProbe.KEY, () => new MonitorProbe());
    }

    async check(monitors: Iterable<Monitor>): Promise<Record<number, ProbeResult>> {
        const results: Record<number, ProbeResult> = {};
        const http = new Map<number, [Monitor, string, number]>();
        let https = 0;

        for (const monitor of monitors) {
            if (monitor.type === 'tcp') {
                results[monitor.id] = await this.tcp(monitor);
                continue;
            }
            const target = await this.httpTarget(monitor);
            if (target instanceof ProbeResult) results[monitor.id] = target;
            else http.set(monitor.id, [monitor, target, monitor.isHttps() ? https++ * 25 : 0]);
        }

        if (http.size > 0) {
            const responses = await Http.pool((pool) =>
                [...http.values()].map(([monitor, resolve, delay]) =>
                    pool
                        .as(String(monitor.id))
                        .withHeaders({ 'User-Agent': MonitorProbe.USER_AGENT, Accept: '*/*' })
                        .withOptions({
                            allow_redirects: false,
                            http_errors: false,
                            delay,
                            timeout: monitor.timeout_seconds,
                            connect_timeout: Math.min(10, monitor.timeout_seconds),
                            curl: { [CURLOPT_RESOLVE]: [resolve] },
                        })
                        .get(String(monitor.url ?? '')),
                ),
            );

            for (const [id, [monitor]] of http) {
                results[id] = await this.httpResult(monitor, responses[String(id)] ?? null);
            }
        }

        return results;
    }

    private async httpTarget(monitor: Monitor): Promise<string | ProbeResult> {
        const parts = parseUrl(String(monitor.url ?? ''));
        const scheme = (parts?.scheme ?? '').toLowerCase();
        const host = parts?.host;

        if (!['http', 'https'].includes(scheme) || typeof host !== 'string' || host === '') {
            return ProbeResult.fail('Not a valid http or https address.');
        }

        const addresses = await this.resolver.resolve(host);
        if (addresses.length === 0) return ProbeResult.fail(await this.unresolved(host));

        const port = parts?.port ?? (scheme === 'https' ? 443 : 80);
        const ip = addresses[0].includes(':') ? `[${addresses[0]}]` : addresses[0];

        return host.replace(/^[[\]]+|[[\]]+$/g, '') + `:${port}:${ip}`;
    }

    private async httpResult(monitor: Monitor, response: unknown): Promise<ProbeResult> {
        if (response instanceof Error) {
            return ProbeResult.fail(MonitorProbe.describe(response.message, monitor.timeout_seconds));
        }
        if (!(response instanceof Response)) return ProbeResult.fail('No response.');

        const seconds = response.handlerStats().total_time;
        const ms = typeof seconds === 'number' && Number.isFinite(seconds) ? Math.round(seconds * 1000) : null;
        const status = response.status();

        const expected = monitor.expected_status;
        if (expected !== null ? status !== expected : status < 200 || status >= 400) {
            return ProbeResult.fail(expected !== null ? `Returned ${status}, expected ${expected}.` : `Returned ${status}.`, ms, status);
        }

        if (monitor.keyword !== null && monitor.keyword !== '' && !response.body().toLowerCase().includes(monitor.keyword.toLowerCase())) {
            return ProbeResult.fail(`“${monitor.keyword}” isn’t on the page.`, ms, status);
        }

        return new ProbeResult(true, ms, status);
    }

    private async tcp(monitor: Monitor): Promise<ProbeResult> {
        const host = String(monitor.host ?? '');
        const addresses = await this.resolver.resolve(host);
        if (addresses.length === 0 || monitor.port === null) return ProbeResult.fail(await this.unresolved(host));

        const start = process.hrtime.bigint();
        const error = await new Promise<{ code: string; message: string } | null>((resolve) => {
            const socket = net.createConnection({ host: addresses[0], port: monitor.port as number });
            const done = (value: { code: string; message: string } | null) => {
                socket.destroy();
                resolve(value);
            };
            socket.setTimeout(monitor.timeout_seconds * 1000, () => done({ code: 'ETIMEDOUT', message: 'Connection timed out' }));
            socket.once('connect', () => done(null));
            socket.once('error', (e: NodeJS.ErrnoException) => done({ code: e.code ?? '', message: e.message }));
        });
        const ms = Math.round(Number(process.hrtime.bigint() - start) / 1_000_000);

        if (error !== null) {
            if (error.code === 'ETIMEDOUT' || error.message.toLowerCase().includes('timed out')) return ProbeResult.fail(`Timed out after ${monitor.timeout_seconds} s.`);
            if (error.code === 'ECONNREFUSED' || error.message.toLowerCase().includes('refused')) return ProbeResult.fail('Connection refused.');
            return ProbeResult.fail(error.message !== '' ? error.message.charAt(0).toUpperCase() + error.message.slice(1) + '.' : 'Could not connect.');
        }

        return new ProbeResult(true, ms);
    }

    async certificateExpiry(monitor: Monitor): Promise<Carbon | null> {
        const parts = parseUrl(String(monitor.url ?? ''));
        const host = parts?.host;
        if (typeof host !== 'string' || !monitor.isHttps()) return null;

        const addresses = await this.resolver.resolve(host);
        if (addresses.length === 0) return null;

        const validTo = await new Promise<string | null>((resolve) => {
            const socket = tls.connect({ host: addresses[0], port: parts?.port ?? 443, servername: host.replace(/^[[\]]+|[[\]]+$/g, ''), rejectUnauthorized: false, timeout: 5000 });
            const done = (value: string | null) => {
                socket.destroy();
                resolve(value);
            };
            socket.once('secureConnect', () => done(socket.getPeerCertificate()?.valid_to ?? null));
            socket.once('timeout', () => done(null));
            socket.once('error', () => done(null));
        });
        const ms = validTo === null ? NaN : Date.parse(validTo);

        return Number.isFinite(ms) ? Carbon.createFromTimestamp(Math.trunc(ms / 1000)) : null;
    }

    private async unresolved(host: string): Promise<string> {
        const ip = filterIp(host.replace(/^[[\]]+|[[\]]+$/g, ''));
        if (ip || (await MonitorProbe.resolvesAtAll(host))) return 'Private and internal addresses can’t be monitored from the panel.';

        return `Couldn’t find ${host} in DNS.`;
    }

    private static async resolvesAtAll(host: string): Promise<boolean> {
        try {
            return (await dns.promises.lookup(host, { all: true })).length > 0;
        } catch {
            return false;
        }
    }

    private static describe(message: string, timeout: number): string {
        if (message.includes('cURL error 28')) return `Timed out after ${timeout} s.`;
        if (message.includes('cURL error 7')) return 'Connection refused.';
        if (message.includes('cURL error 6')) return 'Couldn’t resolve the host.';
        if (message.includes('cURL error 60') || message.includes('cURL error 51')) return 'The certificate isn’t valid for this address.';
        if (message.includes('cURL error 35')) return 'The TLS handshake failed.';
        if (message.includes('cURL error 52')) return 'The server closed the connection without replying.';
        if (message.includes('cURL error 56')) return 'The connection was reset.';
        const head = message.split('(')[0];
        return (head !== '' ? head : message).replace(/^cURL error \d+: /, '');
    }
}
