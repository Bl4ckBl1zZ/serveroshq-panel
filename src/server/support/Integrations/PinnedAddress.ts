/**
 * App\Support\Integrations\PinnedAddress (app/Support/Integrations/PinnedAddress.php): the
 * address of a service a person runs themselves (n8n, OpenBao), kept in one form, and
 * the HTTP options that pin a request to it to the address its host resolves to now.
 *
 *   PinnedAddress.normalise('n8n.acme.dev/api/v1', '#/api/v1$#') // 'https://n8n.acme.dev'
 *   await PinnedAddress.options('https://n8n.acme.dev')           // { allow_redirects: false, curl: { CURLOPT_RESOLVE: [...] } }
 */
import { CURLOPT_RESOLVE } from '@/server/httpClient';
import { config } from '@/server/laravel/config';
import { checkIp, filterIp } from '@/server/laravel/ip';
import { pcre } from '@/server/laravel/validation';
import { __, type Replace } from '@/server/laravel/translator';
import { Edition } from '@/server/support/Edition';
import { hostResolver } from '@/server/support/Monitors/HostResolver';
import { IntegrationFailed } from './IntegrationFailed';
import { parseUrl } from './php';

const LINK_LOCAL = ['169.254.0.0/16', 'fe80::/10'];

const t = (text: string, replace: Replace = {}): string => __(text, replace);

const schemes = (): string[] => (Edition.selfHosted() ? ['https', 'http'] : ['https']);

export class PinnedAddress {
    /**
     * The address as it's kept: a scheme, a host, an optional port and path, no trailing
     * slash. A path matching `strip` (a PHP regex like #/api/v1$#) is dropped. Null when
     * it isn't one.
     */
    static normalise(url: string | null, strip = ''): string | null {
        url = (url ?? '').trim();
        if (url === '') return null;
        if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = 'https://' + url;
        const parts = parseUrl(url);
        const scheme = (parts?.scheme ?? '').toLowerCase();
        if (
            parts === null ||
            !schemes().includes(scheme) ||
            (parts.host ?? '') === '' ||
            parts.user !== undefined ||
            parts.pass !== undefined ||
            parts.query !== undefined ||
            parts.fragment !== undefined
        ) {
            return null;
        }
        const host = parts.host!.toLowerCase();
        if (!/^(?:\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*)$/.test(host)) return null;
        let path = (parts.path ?? '').replace(/\/+$/, '');
        if (strip !== '') {
            const re = pcre(strip);
            path = path.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'), '').replace(/\/+$/, '');
        }
        if (path !== '' && !/^(?:\/[A-Za-z0-9._~-]+){1,5}$/.test(path)) return null;
        const fallback = scheme === 'https' ? 443 : 80;
        const port = parts.port !== undefined && parts.port !== fallback ? ':' + parts.port : '';

        return `${scheme}://${host}${port}${path}`;
    }

    static host(address: string): string {
        return parseUrl(address)?.host ?? '';
    }

    /**
     * HTTP options that pin a request to `url`'s host to the address it resolves to now.
     *
     * @throws IntegrationFailed when the host can't be found or points somewhere ServerOS won't go
     */
    static async options(url: string, field: string | null = 'url'): Promise<Record<string, unknown>> {
        const parts = parseUrl(url);
        const scheme = (parts?.scheme ?? '').toLowerCase();
        const host = (parts?.host ?? '').replace(/^\[+|\]+$/g, '');
        if (host === '' || !schemes().includes(scheme)) {
            throw new IntegrationFailed(t('That isn’t an address ServerOS can call. Use one that starts with https://.'), IntegrationFailed.INVALID, null, field);
        }

        const addresses = await hostResolver().resolve(host);
        if (addresses.length === 0 || addresses.some((ip) => checkIp(ip, LINK_LOCAL))) {
            throw new IntegrationFailed(
                t('ServerOS can’t reach :host, or it points into a private network.', { host }) +
                    (Edition.selfHosted() && !config('monitors.allow_private') ? ' ' + t('To use a private address, set MONITORS_ALLOW_PRIVATE=true.') : ''),
                IntegrationFailed.INVALID,
                null,
                field,
            );
        }

        const options: Record<string, unknown> = { allow_redirects: false };
        if (!filterIp(host)) {
            const port = parts?.port ?? (scheme === 'https' ? 443 : 80);
            const ip = addresses[0].includes(':') ? `[${addresses[0]}]` : addresses[0];
            options.curl = { [CURLOPT_RESOLVE]: [`${host}:${port}:${ip}`] };
        }

        return options;
    }
}
