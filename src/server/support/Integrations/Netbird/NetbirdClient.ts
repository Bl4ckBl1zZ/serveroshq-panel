/**
 * App\Support\Integrations\Netbird\NetbirdClient (app/Support/Integrations/Netbird/NetbirdClient.php):
 * NetBird's API (api.netbird.io/api, Authorization: Token), on NetBird Cloud or a self-hosted
 * management server. Every request is pinned to the management address it was given
 * (PinnedAddress).
 */
import type { PendingRequest, Response } from '@/server/httpClient';
import { IntegrationFailed } from '../IntegrationFailed';
import { PinnedAddress } from '../PinnedAddress';
import { type Json, ProviderClient } from '../ProviderClient';
import { NetbirdDevices } from './NetbirdDevices';

export class NetbirdClient extends ProviderClient {
    static readonly URL = 'https://api.netbird.io';

    private pinned: Record<string, unknown> = {};

    constructor(
        private readonly token: string,
        private readonly url: string = NetbirdClient.URL,
    ) {
        super();
    }

    /** The management address as it's kept, from what was typed (an /api on the end is dropped). */
    static normalise(url: string | null): string | null {
        return PinnedAddress.normalise(url, '#/api$#');
    }

    protected baseUrl(): string {
        return this.url + '/api';
    }

    protected providerName(): string {
        return 'NetBird';
    }

    protected headers(): Record<string, string> {
        return { Authorization: 'Token ' + this.token };
    }

    protected override providerMessage(response: Response): string | null {
        const message = response.json('message');

        return typeof message === 'string' ? message : null;
    }

    protected override request(): PendingRequest {
        return super.request().withOptions(this.pinned);
    }

    protected override async send(method: string, path: string, options: Record<string, unknown>): Promise<Json> {
        this.pinned = await PinnedAddress.options(this.url);

        return super.send(method, path, options);
    }

    /**
     * A redirect means the typed address isn't the one it runs at, and a body that isn't a
     * JSON list is a login page or a proxy, not an answer: read as an empty list it would say
     * the token works and prune what's kept.
     */
    protected override decode(response: Response): Json {
        if (response.redirect()) {
            throw new IntegrationFailed(this.t('NetBird sent a redirect. Use the address it runs at, not one that forwards.'), IntegrationFailed.INVALID, null, 'url');
        }

        // Only a JSON array is a list: {} and {"0": …} must not pass for one.
        let decoded: unknown = null;
        try {
            decoded = JSON.parse(response.body());
        } catch {
            decoded = null;
        }
        if (!Array.isArray(decoded)) {
            throw new IntegrationFailed(this.t('NetBird didn’t answer with a peer list. Check the management address is its API.'), IntegrationFailed.INVALID, null, 'url');
        }

        return decoded as unknown as Json;
    }

    /**
     * Every peer on the account, with all fields. An empty account answers with an empty
     * list; an entry without an id is refused whole, so the peers kept from the last good
     * answer stay. @throws IntegrationFailed
     */
    async peers(): Promise<Json[]> {
        const peers = (await this.get('peers')) as unknown as unknown[];
        for (const peer of peers) {
            if (peer === null || typeof peer !== 'object' || NetbirdDevices.peerId((peer as Json).id ?? null) === null) {
                throw new IntegrationFailed(this.t('NetBird answered with a peer that has no usable id. Nothing was changed.'), IntegrationFailed.INVALID);
            }
        }

        return [...peers] as Json[];
    }
}
