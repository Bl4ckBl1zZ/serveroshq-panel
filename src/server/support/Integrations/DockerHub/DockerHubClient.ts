/**
 * App\Support\Integrations\DockerHub\DockerHubClient: the Docker Hub API
 * (docs.docker.com/reference/api/hub/latest), signed in with a username and personal
 * access token. The token is swapped for an access token at POST /v2/auth/token, which
 * lasts ten minutes, so it's kept encrypted in the cache for nine. Only the
 * namespace-scoped repository routes are used.
 */
import { ConnectionException, Http, type Response } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { decryptString, encryptString } from '@/server/laravel/encrypter';
import { hashHmac } from '@/server/laravel/hmac';
import { rawurlencode } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import { asList } from '../php';
import { type Json, ProviderClient } from '../ProviderClient';

const PAGE = 100;

export class DockerHubClient extends ProviderClient {
    static readonly URL = 'https://hub.docker.com/v2';

    private accessTokenValue: string | null = null;
    private forgetCache = false;

    constructor(
        private readonly username: string,
        private readonly token: string,
    ) {
        super();
    }

    protected baseUrl(): string {
        return DockerHubClient.URL;
    }

    protected providerName(): string {
        return 'Docker Hub';
    }

    protected headers(): Record<string, string> {
        return { Authorization: 'Bearer ' + (this.accessTokenValue ?? '') };
    }

    protected override async send(method: string, path: string, options: Record<string, unknown>): Promise<Json> {
        await this.accessToken();
        try {
            return await super.send(method, path, options);
        } finally {
            if (this.forgetCache) {
                this.forgetCache = false;
                await Cache.forget(this.cacheKey());
            }
        }
    }

    protected override providerMessage(response: Response): string | null {
        for (const key of ['message', 'detail']) {
            const said = response.json(key);
            if (typeof said === 'string' && said !== '') return said;
        }

        return null;
    }

    protected override failure(response: Response): IntegrationFailed | null {
        if (response.status() === 401) this.forgetCache = true;
        if (response.status() === 401) {
            return new IntegrationFailed(this.t('Docker Hub turned the token down. Check it’s copied in full, still active, and belongs to this username.'), IntegrationFailed.CREDENTIALS, 401, 'token');
        }
        if (response.status() === 403) {
            return new IntegrationFailed(this.t('Docker Hub says this token can’t read that. Give it Read-only access, from an account that can see the repository.'), IntegrationFailed.PERMISSION, 403);
        }

        return null;
    }

    /** How many repositories a namespace (the account, or an organization) has that this token can see. @throws IntegrationFailed */
    async count(namespace: string): Promise<number> {
        return Math.trunc(Number((await this.get(DockerHubClient.namespace(namespace) + '/repositories', { page_size: 1 })).count ?? 0)) || 0;
    }

    /** A namespace's repositories, most recently pushed first. @throws IntegrationFailed */
    async repositories(namespace: string, pages = 5): Promise<Json[]> {
        return this.all(DockerHubClient.namespace(namespace) + '/repositories', { ordering: '-last_updated' }, pages);
    }

    /** A repository's tags, most recently pushed first. @throws IntegrationFailed */
    async tags(namespace: string, repository: string, pages = 2): Promise<Json[]> {
        const tags = await this.all(DockerHubClient.namespace(namespace) + '/repositories/' + rawurlencode(repository) + '/tags', {}, pages);
        const at = (tag: Json) => String(tag.tag_last_pushed ?? tag.last_updated ?? '');

        return tags
            .map((tag, index) => ({ tag, index }))
            .sort((a, b) => (at(b.tag) < at(a.tag) ? -1 : at(b.tag) > at(a.tag) ? 1 : a.index - b.index))
            .map(({ tag }) => tag);
    }

    /** @throws IntegrationFailed */
    async tag(namespace: string, repository: string, tag: string): Promise<Json> {
        return this.get(DockerHubClient.namespace(namespace) + '/repositories/' + rawurlencode(repository) + '/tags/' + rawurlencode(tag));
    }

    private async all(path: string, query: Record<string, unknown>, pages: number): Promise<Json[]> {
        const out: Json[] = [];
        for (let page = 1; page <= pages; page++) {
            const body = await this.get(path, { ...query, page, page_size: PAGE });
            for (const row of asList(body.results ?? [])) {
                if (row !== null && typeof row === 'object') out.push(row as Json);
            }
            if (typeof body.next !== 'string' || body.next === '') break;
        }

        return out;
    }

    private static namespace(namespace: string): string {
        return 'namespaces/' + rawurlencode(namespace.toLowerCase());
    }

    private cacheKey(): string {
        return 'integrations:docker-hub:token:' + hashHmac('sha256', this.username.toLowerCase() + '\n' + this.token, String(config('app.key') ?? ''));
    }

    /** @throws IntegrationFailed */
    async accessToken(): Promise<string> {
        if (this.accessTokenValue !== null) return this.accessTokenValue;

        const key = this.cacheKey();
        const cached = await Cache.get<unknown>(key);
        if (typeof cached === 'string') {
            try {
                return (this.accessTokenValue = decryptString(cached));
            } catch {
                await Cache.forget(key);
            }
        }

        let response: Response;
        try {
            response = await Http.acceptJson().asJson().timeout(15).connectTimeout(5).post(DockerHubClient.URL + '/auth/token', { identifier: this.username, secret: this.token });
        } catch (e) {
            if (e instanceof ConnectionException) throw new IntegrationFailed(this.t(':provider couldn’t be reached. Try again in a few minutes.'), IntegrationFailed.UNAVAILABLE);
            throw e;
        }

        const token = response.json('access_token');
        if (!response.successful() || typeof token !== 'string' || token === '') {
            if (response.status() === 429) throw new IntegrationFailed(this.t(':provider is limiting requests from this account right now. Try again in a few minutes.'), IntegrationFailed.RATE_LIMITED, 429);
            if (response.status() >= 500) throw new IntegrationFailed(this.t(':provider isn’t answering properly right now. Try again in a few minutes.'), IntegrationFailed.UNAVAILABLE, response.status());
            throw new IntegrationFailed(
                this.t('Docker Hub turned the username and token down. Check the token is copied in full, still active, and made by this account.'),
                IntegrationFailed.CREDENTIALS,
                response.status(),
                'token',
            );
        }
        await Cache.put(key, encryptString(token), now().addMinutes(9));

        return (this.accessTokenValue = token);
    }
}
