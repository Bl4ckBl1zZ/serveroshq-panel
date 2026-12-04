/**
 * App\Support\Ai\CompatibleEndpoint (app/Support/Ai/CompatibleEndpoint.php).
 *
 * An OpenAI-compatible API at an address the workspace chose, like OpenRouter,
 * DeepSeek, Groq or Ollama. The address is resolved once per request and the
 * connection pinned to that answer, so it can't be pointed into the panel's
 * own network. Self-hosted panels may use private addresses with
 * MONITORS_ALLOW_PRIVATE=true, as monitors and webhooks do; link-local
 * addresses, like the cloud metadata service, are always refused.
 */
import { CURLOPT_RESOLVE, Http, type PendingRequest } from '@/server/httpClient';
import { checkIp, filterIp } from '@/server/laravel/ip';
import { Edition } from '@/server/support/Edition';
import { parseUrl } from '@/server/support/Integrations/php';
import { hostResolver } from '@/server/support/Monitors/HostResolver';
import { CodedRuntimeException } from './php';

const LINK_LOCAL = ['169.254.0.0/16', 'fe80::/10'];

export class CompatibleEndpoint {
    static readonly phpClass = 'App\\Support\\Ai\\CompatibleEndpoint';

    static readonly MAX_BYTES = 5 * 1024 * 1024;

    /** The address as it's kept: http or https, a host, an optional path, nothing else. */
    static normalise(url: string): string | null {
        url = url.trim().replace(/\/+$/, '');
        const parts = parseUrl(url);
        if (
            parts === null ||
            !['http', 'https'].includes((parts.scheme ?? '').toLowerCase()) ||
            (parts.host ?? '') === '' ||
            parts.user !== undefined ||
            parts.query !== undefined ||
            parts.fragment !== undefined
        ) {
            return null;
        }

        return url;
    }

    /** @throws CodedRuntimeException */
    async request(base: string, key: string, timeout: number): Promise<PendingRequest> {
        const parts = parseUrl(base);
        const scheme = (parts?.scheme ?? '').toLowerCase();
        const host = parts?.host ?? '';
        if (host === '' || !['http', 'https'].includes(scheme)) {
            throw new CodedRuntimeException('That isn’t a web address.');
        }
        if (scheme !== 'https' && !Edition.selfHosted()) {
            throw new CodedRuntimeException('The address has to start with https://.');
        }

        const bare = host.replace(/^[[\]]+|[[\]]+$/g, '');
        const addresses = await hostResolver().resolve(bare);
        if (addresses.length === 0 || addresses.some((ip) => checkIp(ip, LINK_LOCAL))) {
            throw new CodedRuntimeException(`Couldn’t find ${bare}, or it points into a private network.` + (Edition.selfHosted() ? ' To use one, set MONITORS_ALLOW_PRIVATE=true.' : ''));
        }

        const options: Record<string, unknown> = {
            allow_redirects: false,
            progress: (total: number, downloaded: number) => {
                if (total > CompatibleEndpoint.MAX_BYTES || downloaded > CompatibleEndpoint.MAX_BYTES) {
                    throw CompatibleEndpoint.tooLarge(bare);
                }
            },
        };
        if (!filterIp(bare)) {
            const port = parts?.port ?? (scheme === 'https' ? 443 : 80);
            const ip = addresses[0].includes(':') ? `[${addresses[0]}]` : addresses[0];
            options.curl = { [CURLOPT_RESOLVE]: [`${host}:${port}:${ip}`] };
        }

        const request = Http.connectTimeout(10).timeout(timeout).withOptions(options);
        if (key !== '') {
            request.withToken(key);
        }

        return request.withResponseMiddleware((response) => {
            if (response.bytes().length > CompatibleEndpoint.MAX_BYTES) {
                throw CompatibleEndpoint.tooLarge(bare);
            }

            return response;
        });
    }

    private static tooLarge(host: string): CodedRuntimeException {
        return new CodedRuntimeException(`${host} sent back more than ${CompatibleEndpoint.MAX_BYTES / 1024 / 1024} MB. Check the address.`);
    }

    static url(base: string, path: string): string {
        return base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '');
    }

    static host(base: string): string {
        return parseUrl(base)?.host ?? '';
    }
}
