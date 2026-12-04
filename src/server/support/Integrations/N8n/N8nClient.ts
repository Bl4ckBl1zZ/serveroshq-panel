/**
 * App\Support\Integrations\N8n\N8nClient: n8n's public REST API (docs.n8n.io/api), on n8n
 * Cloud or a self-hosted instance, signed in with an API key in X-N8N-API-KEY. The
 * instance's address is pinned for every request (PinnedAddress).
 */
import type { PendingRequest, Response } from '@/server/httpClient';
import { IntegrationFailed } from '../IntegrationFailed';
import { PinnedAddress } from '../PinnedAddress';
import { type Json, ProviderClient } from '../ProviderClient';

const PAGE = 250;

export class N8nClient extends ProviderClient {
    private pinned: Record<string, unknown> = {};

    constructor(
        private readonly instance: string,
        private readonly key: string,
    ) {
        super();
    }

    /** The instance's address as it's kept, from what was typed (an /api/v1 on the end is dropped). */
    static normalise(url: string | null | undefined): string | null {
        return PinnedAddress.normalise(url ?? null, '#/api/v1$#');
    }

    protected baseUrl(): string {
        return this.instance + '/api/v1';
    }

    protected providerName(): string {
        return 'n8n';
    }

    protected headers(): Record<string, string> {
        return { 'X-N8N-API-KEY': this.key, 'User-Agent': 'ServerOS' };
    }

    protected override providerMessage(response: Response): string | null {
        const message = response.json('message');

        return typeof message === 'string' && message.trim() !== '' ? message.trim() : null;
    }

    protected override failure(response: Response): IntegrationFailed | null {
        if (response.status() === 401) {
            return new IntegrationFailed(this.t('n8n turned the API key down. Check it’s copied in full and hasn’t expired.'), IntegrationFailed.CREDENTIALS, 401);
        }
        if (response.status() === 403) {
            return new IntegrationFailed(
                this.t('This n8n API key isn’t allowed to do that. Give it the workflow scopes ServerOS needs, or make one without scopes.'),
                IntegrationFailed.PERMISSION,
                403,
            );
        }

        return null;
    }

    /** Every workflow, a page of 250 at a time, up to `pages` pages. */
    async workflows(pages = 8): Promise<Json[]> {
        const items: Json[] = [];
        let cursor: string | null = null;
        for (let page = 0; page < pages; page++) {
            const query: Record<string, unknown> = { limit: PAGE, excludePinnedData: 'true' };
            if (cursor !== null) query.cursor = cursor;
            const body: Json = await this.get('workflows', query);
            const data = body.data;
            for (const item of data !== null && typeof data === 'object' ? Object.values(data) : []) {
                if (item !== null && typeof item === 'object' && !Array.isArray(item) && (item as Json).id !== undefined && (item as Json).id !== null) items.push(item as Json);
            }
            cursor = typeof body.nextCursor === 'string' && body.nextCursor !== '' ? body.nextCursor : null;
            if (cursor === null) break;
        }

        return items;
    }

    protected override request(): PendingRequest {
        return super.request().withOptions(this.pinned);
    }

    protected override async send(method: string, path: string, options: Record<string, unknown>): Promise<Json> {
        this.pinned = await PinnedAddress.options(this.instance);

        return super.send(method, path, options);
    }
}
