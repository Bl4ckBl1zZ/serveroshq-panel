/**
 * App\Support\Integrations\GitLab\GitLabClient: the GitLab REST API (docs.gitlab.com/api) of
 * gitlab.com or a self-managed instance. The instance's address is resolved for every
 * request and the connection pinned to that answer, so it can never be pointed into the
 * panel's own network, and redirects aren't followed.
 */
import { ConnectionException, CURLOPT_RESOLVE, type PendingRequest, type Response } from '@/server/httpClient';
import { checkIp, filterIp } from '@/server/laravel/ip';
import { ltrim } from '@/server/laravel/php';
import { hostResolver } from '@/server/support/Monitors/HostResolver';
import { rawurlencode } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import { parseUrl } from '../php';
import { type Json, ProviderClient } from '../ProviderClient';

const PAGE = 100;
const LINK_LOCAL = ['169.254.0.0/16', 'fe80::/10'];

export class GitLabClient extends ProviderClient {
    static readonly GITLAB_COM = 'https://gitlab.com';

    private pinned: Record<string, unknown> = {};

    constructor(
        private readonly instance: string,
        private readonly token: string,
    ) {
        super();
    }

    /** The instance's address as it's kept: https, a host, an optional port and path, no trailing slash. Null when it isn't one. */
    static normalise(url: string | null | undefined): string | null {
        url = String(url ?? '').trim();
        if (url === '') return GitLabClient.GITLAB_COM;
        if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = 'https://' + url;
        const parts = parseUrl(url);
        if (
            parts === null ||
            (parts.scheme ?? '').toLowerCase() !== 'https' ||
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
        const path = (parts.path ?? '').replace(/\/+$/, '').replace(/\/api\/v4\/?$/, '').replace(/\/+$/, '');
        if (path !== '' && !/^(?:\/[A-Za-z0-9._~-]+){1,5}$/.test(path)) return null;
        const port = parts.port !== undefined && parts.port !== 443 ? ':' + parts.port : '';

        return `https://${host}${port}${path}`;
    }

    static host(instance: string): string {
        return parseUrl(instance)?.host ?? '';
    }

    static project(path: string): string {
        return 'projects/' + rawurlencode(path);
    }

    protected baseUrl(): string {
        return this.instance + '/api/v4';
    }

    protected providerName(): string {
        return 'GitLab';
    }

    protected headers(): Record<string, string> {
        return this.token === '' ? { 'User-Agent': 'ServerOS' } : { 'PRIVATE-TOKEN': this.token, 'User-Agent': 'ServerOS' };
    }

    protected override providerMessage(response: Response): string | null {
        let message: unknown = response.json('message') ?? response.json('error_description') ?? response.json('error');
        if (message !== null && typeof message === 'object') {
            message = flatten(message)
                .filter((line): line is string => typeof line === 'string')
                .join(' ');
        }

        return typeof message === 'string' && message !== '' ? message.replace(/^\d{3} /, '') : null;
    }

    protected override failure(response: Response): IntegrationFailed | null {
        if (response.status() === 403 && response.json('error') === 'insufficient_scope') {
            const given = response.json('scope');
            const scope = typeof given === 'string' ? given.split(' ')[0] : 'api';

            return new IntegrationFailed(this.t('This GitLab token needs the :scope scope for that. Make a token with it, then connect it again.', { scope }), IntegrationFailed.PERMISSION, 403);
        }

        return null;
    }

    /** Every page of a list, up to five hundred items. */
    async all(path: string, query: Record<string, unknown> = {}, pages = 5): Promise<Json[]> {
        const items: Json[] = [];
        for (let page = 1; page <= pages; page++) {
            const body = Object.values(await this.get(path, { ...query, page, per_page: PAGE }));
            for (const item of body) {
                if (item !== null && typeof item === 'object') items.push(item as Json);
            }
            if (body.length < PAGE) break;
        }

        return items;
    }

    /** A file's raw contents, or null when it isn't there. @throws IntegrationFailed */
    async raw(path: string, query: Record<string, unknown> = {}): Promise<string | null> {
        await this.pin();
        let response: Response;
        try {
            response = await this.request().get(ltrim(path, '/'), query);
        } catch (e) {
            if (e instanceof ConnectionException) {
                throw new IntegrationFailed(this.t(':provider couldn’t be reached. Try again in a few minutes.'), IntegrationFailed.UNAVAILABLE);
            }
            throw e;
        }

        return response.successful() && Buffer.byteLength(response.body()) <= 512 * 1024 ? response.body() : null;
    }

    protected override request(): PendingRequest {
        return super.request().withOptions(this.pinned);
    }

    protected override async send(method: string, path: string, options: Record<string, unknown>): Promise<Json> {
        await this.pin();

        return super.send(method, path, options);
    }

    /** PHP's request(): resolves the instance now and pins the connection to it. */
    private async pin(): Promise<void> {
        const host = GitLabClient.host(this.instance).replace(/^\[+|\]+$/g, '');
        const addresses = await hostResolver().resolve(host);
        if (addresses.length === 0 || addresses.some((ip) => checkIp(ip, LINK_LOCAL))) {
            throw new IntegrationFailed(this.t('ServerOS can’t reach :host, or it points into a private network.', { host }), IntegrationFailed.INVALID);
        }
        const options: Record<string, unknown> = { allow_redirects: false };
        if (!filterIp(host)) {
            const port = parseUrl(this.instance)?.port ?? 443;
            const ip = addresses[0].includes(':') ? `[${addresses[0]}]` : addresses[0];
            options.curl = { [CURLOPT_RESOLVE]: [`${host}:${port}:${ip}`] };
        }
        this.pinned = options;
    }
}

function flatten(value: unknown): unknown[] {
    if (value === null || typeof value !== 'object') return [value];
    return Object.values(value).flatMap((v) => flatten(v));
}
