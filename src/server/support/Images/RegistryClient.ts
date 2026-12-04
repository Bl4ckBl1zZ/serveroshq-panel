/**
 * App\Support\Images\RegistryClient: asks a registry which image a tag points at, the way
 * Docker does before a pull: a HEAD for the tag's manifest (an index for multi-platform
 * images), signing in with a token when the registry asks. HEADs don't count against
 * Docker Hub's pull limits. Answers are kept for most of an hour, so a tag used on many
 * machines is asked about once.
 */
import { createHash } from 'node:crypto';
import { ConnectionException, CURLOPT_RESOLVE, Http, type PendingRequest, type Response } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import type { ContainerRegistry } from '@/server/models/ContainerRegistry';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { rawurlencode } from '@/server/support/Integrations/cloud';
import { parseUrl } from '@/server/support/Integrations/php';
import { type HostResolver, hostResolver } from '@/server/support/Monitors/HostResolver';
import type { ImageReference } from './ImageReference';

const ACCEPT = [
    'application/vnd.oci.image.index.v1+json',
    'application/vnd.docker.distribution.manifest.list.v2+json',
    'application/vnd.docker.distribution.manifest.v2+json',
    'application/vnd.oci.image.manifest.v1+json',
];

export class RegistryClient {
    static readonly KEY = 'App\\Support\\Images\\RegistryClient';
    static readonly CACHE_MINUTES = 50;

    constructor(private readonly hosts: HostResolver | null = null) {}

    static make(): RegistryClient {
        return app.bound(RegistryClient.KEY) ? app.make<RegistryClient>(RegistryClient.KEY) : new RegistryClient();
    }

    /**
     * The digest the tag points at now (`sha256:…`). Fresh skips the kept answer, for when a
     * push just moved the tag. @throws RuntimeException when the registry can't be asked or won't say
     */
    async digest(image: ImageReference, login: ContainerRegistry | null = null, fresh = false): Promise<string> {
        const key = 'images:digest:' + createHash('sha1').update(image.display() + '|' + (login !== null ? login.id + ':' + (login.updated_at?.getTimestamp() ?? '') : ''), 'utf8').digest('hex');

        const cached = fresh ? null : await Cache.get<unknown>(key);
        if (typeof cached === 'string') return cached;

        const digest = await this.ask(image, login);
        await Cache.put(key, digest, now().addMinutes(RegistryClient.CACHE_MINUTES));

        return digest;
    }

    private async ask(image: ImageReference, login: ContainerRegistry | null): Promise<string> {
        const url = 'https://' + image.apiHost() + '/v2/' + image.repository + '/manifests/' + rawurlencode(image.tag);

        let response: Response;
        try {
            response = await (await this.http(url)).head(url);
            if (response.status() === 401) {
                const token = await this.token(response, image, login);
                let request = await this.http(url);
                if (token !== null) request = request.withToken(token);
                if (token === null && login !== null) request = request.withBasicAuth(login.username, login.password);
                response = await request.head(url);
            }
        } catch (e) {
            if (e instanceof ConnectionException) throw new RuntimeException(__('Couldn’t reach :host.', { host: image.registry }));
            throw e;
        }

        if ([401, 403].includes(response.status())) {
            throw new RuntimeException(login === null ? __('The registry wants a login. Add one in Settings › Registries to check this image.') : __('The registry turned down the saved login.'));
        }
        if (response.status() === 404) throw new RuntimeException(__('The registry has no :tag tag for this image any more.', { tag: image.tag }));
        if (response.status() === 429) throw new RuntimeException(__('The registry asked us to slow down. It’s checked again later.'));

        const digest = String(response.header('Docker-Content-Digest') ?? '').trim().toLowerCase();
        if (!response.successful() || !/^sha256:[a-f0-9]{64}$/.test(digest)) {
            throw new RuntimeException(__('The registry didn’t say which image the tag points at (HTTP :status).', { status: response.status() }));
        }

        return digest;
    }

    /** A pull token from the realm a 401 names, signed in when there's a login. */
    private async token(challenge: Response, image: ImageReference, login: ContainerRegistry | null): Promise<string | null> {
        const header = String(challenge.header('WWW-Authenticate') ?? '');
        if (!header.toLowerCase().startsWith('bearer ')) return null;
        const params: Record<string, string> = {};
        for (const pair of header.matchAll(/(\w+)="([^"]*)"/g)) params[pair[1].toLowerCase()] = pair[2];
        const realm = params.realm ?? '';
        if (!realm.startsWith('https://')) return null;

        const query: Record<string, string> = {};
        if (params.service) query.service = params.service;
        const scope = params.scope ?? 'repository:' + image.repository + ':pull';
        if (scope) query.scope = scope;
        let request = await this.http(realm);
        if (login !== null) request = request.withBasicAuth(String(login.username ?? ''), String(login.password ?? ''));
        const response = await request.get(realm, query);
        if (!response.successful()) return null;
        const token = response.json('token') ?? response.json('access_token');

        return typeof token === 'string' && token !== '' ? token : null;
    }

    /**
     * A request to one https URL, pinned to an address that isn't on a private network
     * (registry names come from machines, so they're never trusted to point somewhere
     * internal), with no redirects. @throws RuntimeException
     */
    private async http(url: string): Promise<PendingRequest> {
        const parts = parseUrl(url);
        const host = String(parts?.host ?? '');
        const port = Math.trunc(Number(parts?.port ?? 443));
        const addresses = host === '' ? [] : await (this.hosts ?? hostResolver()).resolveOnLan(host);
        if (addresses.length === 0) throw new RuntimeException(__('Couldn’t find :host, or it’s on a private network.', { host }));
        const ip = addresses[0].includes(':') ? '[' + addresses[0] + ']' : addresses[0];

        return Http.timeout(15)
            .connectTimeout(5)
            .withHeaders({ Accept: ACCEPT.join(', '), 'User-Agent': 'ServerOS image check' })
            .withOptions({ allow_redirects: false, curl: { [CURLOPT_RESOLVE]: [`${host}:${port}:${ip}`] } });
    }
}
