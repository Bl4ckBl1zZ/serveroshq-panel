/**
 * App\Sso\SsoHttp (app/Sso/SsoHttp.php): every request to an identity provider (discovery,
 * keys, tokens, metadata) goes to a public https address. It resolves the host itself, checks
 * every address, pins the connection to one of them (CURLOPT_RESOLVE) and follows at most three
 * redirects, checking each hop the same way, so a provider's URL can't reach the panel's own
 * network. No proxy (it would skip the pinned address) and at most 1 MB back.
 */
import { config } from '@/server/laravel/config';
import { checkIp, filterIp } from '@/server/laravel/ip';
import { parseUrl } from '@/server/support/Integrations/php';
import { ConnectionException, CURLOPT_RESOLVE, Http, type PendingRequest, type Response } from '@/server/httpClient';
import { SsoException } from './SsoException';
import { SsoResolver } from './SsoResolver';

const BLOCKED = [
    '0.0.0.0/8',
    '100.64.0.0/10',
    '127.0.0.0/8',
    '169.254.0.0/16',
    '192.0.0.0/24',
    '192.0.2.0/24',
    '198.18.0.0/15',
    '198.51.100.0/24',
    '203.0.113.0/24',
    '224.0.0.0/4',
    '240.0.0.0/4',
    '::/128',
    '::1/128',
    '::/96',
    '::ffff:0:0/96',
    '64:ff9b::/96',
    '64:ff9b:1::/48',
    '100::/64',
    '2001::/23',
    '2001:db8::/32',
    '2002::/16',
    'fc00::/7',
    'fe80::/10',
    'ff00::/8',
];

export interface SsoTarget {
    host: string;
    port: number;
    ip: string;
}

interface UrlParts {
    scheme: string;
    host: string;
    port: string;
    hasCredentials: boolean;
}

/** parse_url's scheme, host, port and whether it carries a user or password. */
function parts(url: string): UrlParts | null {
    try {
        const parsed = new URL(url);
        return {
            scheme: parsed.protocol.replace(/:$/, '').toLowerCase(),
            host: parsed.hostname.toLowerCase(),
            port: parsed.port,
            hasCredentials: parsed.username !== '' || parsed.password !== '',
        };
    } catch {
        return null;
    }
}

function tooMuch(): SsoException {
    return new SsoException('The identity provider sent back more than ServerOS reads.', `More than ${SsoHttp.MAX_BYTES} bytes.`);
}

/** The SsoException a failed transfer was carrying (thrown from the progress check), if any. */
function ssoCause(e: unknown): SsoException | null {
    for (let cause: unknown = e; cause !== null && cause !== undefined; cause = (cause as { cause?: unknown }).cause) {
        if (cause instanceof SsoException) return cause;
    }
    return null;
}

export class SsoHttp {
    static phpClass = 'App\\Sso\\SsoHttp';

    private static readonly MAX_REDIRECTS = 3;
    static readonly MAX_BYTES = 1_048_576;

    static async problemWith(url: string): Promise<string | null> {
        try {
            await SsoHttp.target(url);
        } catch (e) {
            if (e instanceof SsoException) return e.message;
            throw e;
        }
        return null;
    }

    /** For addresses a browser is sent to: a redirect, a form action. Anything but a plain web address is refused. */
    static isBrowserSafe(url: string | null | undefined): boolean {
        if (url === null || url === undefined || url === '' || /[\x00-\x20<>"'`\\\x7f]/.test(url)) {
            return false;
        }
        const p = parseUrl(url);
        const scheme = p !== null ? String(p.scheme ?? '').toLowerCase() : '';

        return p !== null && (p.host ?? '') !== '' && (scheme === 'https' || (scheme === 'http' && Boolean(config('sso.allow_insecure_urls'))));
    }

    /** Where to connect: null when insecure URLs are allowed (local testing), so nothing is pinned. */
    static async target(url: string): Promise<SsoTarget | null> {
        const p = parts(url);
        if (p === null || p.host === '' || !['https', 'http'].includes(p.scheme) || p.hasCredentials) {
            throw new SsoException('That doesn’t look like a web address.');
        }
        if (config('sso.allow_insecure_urls')) return null;
        if (p.scheme !== 'https') throw new SsoException('It needs to be an https:// address.');

        const addresses = await SsoResolver.instance().lookup(p.host);
        if (addresses.length === 0) throw new SsoException('That address doesn’t lead anywhere we can reach.');
        for (const ip of addresses) {
            if (!SsoHttp.isPublic(ip)) {
                throw new SsoException('That address doesn’t lead anywhere we can reach.', `${p.host} resolves to ${ip}, which isn’t a public address.`);
            }
        }
        const sorted = [...addresses].sort((a, b) => Number(a.includes(':')) - Number(b.includes(':')));
        return { host: p.host.replace(/^\[+|\]+$/g, ''), port: p.port === '' ? 443 : Number(p.port), ip: sorted[0] };
    }

    static isPublic(ip: string): boolean {
        if (!filterIp(ip, { noPriv: true, noRes: true })) return false;
        return !checkIp(ip, BLOCKED);
    }

    static async client(url: string): Promise<PendingRequest> {
        const target = await SsoHttp.target(url);
        const request = Http.timeout(10)
            .connectTimeout(5)
            .withoutRedirecting()
            .withUserAgent('ServerOS SSO')
            .withOptions({
                // No proxy: it would skip the pinned, checked address.
                proxy: { no: ['*'] },
                progress: (expected: number, received: number) => {
                    if (expected > SsoHttp.MAX_BYTES || received > SsoHttp.MAX_BYTES) throw tooMuch();
                },
            })
            .withResponseMiddleware((response: Response) => {
                if (response.bytes().length > SsoHttp.MAX_BYTES) throw tooMuch();
                return response;
            });
        if (target === null) return request;
        const ip = target.ip.includes(':') ? `[${target.ip}]` : target.ip;
        return request.withOptions({ curl: { [CURLOPT_RESOLVE]: [`${target.host}:${target.port}:${ip}`] } });
    }

    static async get(url: string, prepare: ((request: PendingRequest) => PendingRequest) | null = null): Promise<Response> {
        for (let hop = 0; ; hop++) {
            const request = await SsoHttp.client(url);
            let response: Response;
            try {
                response = await (prepare !== null ? prepare(request) : request).get(url);
            } catch (e) {
                throw ssoCause(e) ?? e;
            }
            if (!response.redirect()) return response;
            const location = response.header('Location');
            if (hop >= SsoHttp.MAX_REDIRECTS || location === '') {
                throw new ConnectionException('Too many redirects, or one without a Location.');
            }
            url = SsoHttp.resolveLocation(url, location);
        }
    }

    private static resolveLocation(base: string, location: string): string {
        if (/^https?:\/\//i.test(location)) return location;
        const parsed = new URL(base);
        const scheme = parsed.protocol.replace(/:$/, '') || 'https';
        const origin = `${scheme}://${parsed.hostname}${parsed.port !== '' ? `:${parsed.port}` : ''}`;
        if (location.startsWith('//')) return `${scheme}:${location}`;
        if (location.startsWith('/')) return origin + location;
        const path = parsed.pathname || '/';
        return origin + path.slice(0, path.lastIndexOf('/') + 1) + location;
    }
}
