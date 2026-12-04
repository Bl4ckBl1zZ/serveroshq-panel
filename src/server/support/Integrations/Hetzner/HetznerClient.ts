/**
 * App\Support\Integrations\Hetzner\HetznerClient: the Hetzner Cloud API
 * (docs.hetzner.cloud). Tokens belong to one project.
 *
 *   await new HetznerClient(token).all('servers', 'servers');
 */
import type { Response } from '@/server/httpClient';
import { rtrim } from '@/server/laravel/php';
import { dig, isRow, values } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import { ProviderClient } from '../ProviderClient';

export class HetznerClient extends ProviderClient {
    static readonly URL = 'https://api.hetzner.cloud/v1';

    private static readonly PAGE = 50;

    private static readonly MAX_PAGES = 20;

    constructor(private readonly token: string) {
        super();
    }

    protected baseUrl(): string {
        return HetznerClient.URL;
    }

    protected providerName(): string {
        return 'Hetzner';
    }

    protected headers(): Record<string, string> {
        return { Authorization: 'Bearer ' + this.token };
    }

    protected override providerMessage(response: Response): string | null {
        const message = response.json('error.message');
        return typeof message === 'string' ? message : null;
    }

    protected override failure(response: Response): IntegrationFailed | null {
        const code = response.json('error.code');
        const said = this.providerMessage(response);
        const status = response.status();

        switch (code) {
            case 'forbidden':
                return new IntegrationFailed(this.t('This token can only read. Make a Read & Write token in the Hetzner Console and connect it again.'), IntegrationFailed.PERMISSION, status);
            case 'resource_limit_exceeded':
                return new IntegrationFailed(this.t('Hetzner says this project has reached a limit: :reason', { reason: rtrim(said ?? '', '.') + '.' }), IntegrationFailed.INVALID, status);
            case 'resource_unavailable':
            case 'placement_error':
                return new IntegrationFailed(this.t('Hetzner can’t make that right now. Try another location or server type.'), IntegrationFailed.UNAVAILABLE, status);
            case 'locked':
                return new IntegrationFailed(this.t('Hetzner is busy with another action on this server. Try again in a minute.'), IntegrationFailed.CONFLICT, status);
            case 'protected':
                return new IntegrationFailed(this.t('This is protected at Hetzner. Turn its protection off in the Hetzner Console first.'), IntegrationFailed.CONFLICT, status);
            case 'uniqueness_error':
                return new IntegrationFailed(this.t('Something in this project already has that name. Pick another.'), IntegrationFailed.INVALID, status);
            case 'maintenance':
                return new IntegrationFailed(this.t('Hetzner is doing maintenance. Try again later.'), IntegrationFailed.UNAVAILABLE, status);
            default:
                return null;
        }
    }

    /** Every page of a list, up to a thousand items. */
    async all(path: string, key: string, query: Record<string, unknown> = {}): Promise<Record<string, unknown>[]> {
        const items: Record<string, unknown>[] = [];
        let page = 1;

        for (let i = 0; i < HetznerClient.MAX_PAGES; i++) {
            const body = await this.get(path, { ...query, page, per_page: HetznerClient.PAGE });
            for (const item of values(body[key])) {
                if (isRow(item)) items.push(item);
            }
            const next = dig(body, 'meta', 'pagination', 'next_page');
            if (typeof next !== 'number' || !Number.isInteger(next) || next <= page) break;
            page = next;
        }

        return items;
    }
}
