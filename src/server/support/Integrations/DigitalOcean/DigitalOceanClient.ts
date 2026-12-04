/**
 * App\Support\Integrations\DigitalOcean\DigitalOceanClient: the DigitalOcean API
 * (docs.digitalocean.com/reference/api). Tokens belong to one team.
 *
 *   await new DigitalOceanClient(token).all('droplets', 'droplets');
 */
import type { Response } from '@/server/httpClient';
import { dig, isRow, values } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import { ProviderClient } from '../ProviderClient';

export class DigitalOceanClient extends ProviderClient {
    static readonly URL = 'https://api.digitalocean.com/v2';

    private static readonly PAGE = 200;

    private static readonly MAX_PAGES = 20;

    constructor(private readonly token: string) {
        super();
    }

    protected baseUrl(): string {
        return DigitalOceanClient.URL;
    }

    protected providerName(): string {
        return 'DigitalOcean';
    }

    protected headers(): Record<string, string> {
        return { Authorization: 'Bearer ' + this.token };
    }

    protected override providerMessage(response: Response): string | null {
        const message = response.json('message');
        return typeof message === 'string' ? message : null;
    }

    protected override failure(response: Response): IntegrationFailed | null {
        const said = (this.providerMessage(response) ?? '').toLowerCase();
        const status = response.status();

        if (status === 403) {
            return new IntegrationFailed(this.t('DigitalOcean says this token can’t do that. Make a token with Full Access, or with write scopes for droplets, and connect it again.'), IntegrationFailed.PERMISSION, 403);
        }
        if (status === 422 && said.includes('pending event')) {
            return new IntegrationFailed(this.t('DigitalOcean is busy with another action on this droplet. Try again in a minute.'), IntegrationFailed.CONFLICT, 422);
        }
        if (status === 422 && said.includes('droplet limit')) {
            return new IntegrationFailed(this.t('This team has reached its droplet limit at DigitalOcean. Raise it there, or delete a droplet first.'), IntegrationFailed.INVALID, 422);
        }

        return null;
    }

    /** Every page of a list, up to four thousand items. */
    async all(path: string, key: string, query: Record<string, unknown> = {}): Promise<Record<string, unknown>[]> {
        const items: Record<string, unknown>[] = [];

        for (let page = 1; page <= DigitalOceanClient.MAX_PAGES; page++) {
            const body = await this.get(path, { ...query, page, per_page: DigitalOceanClient.PAGE });
            for (const item of values(body[key])) {
                if (isRow(item)) items.push(item);
            }
            if (typeof dig(body, 'links', 'pages', 'next') !== 'string') break;
        }

        return items;
    }
}
