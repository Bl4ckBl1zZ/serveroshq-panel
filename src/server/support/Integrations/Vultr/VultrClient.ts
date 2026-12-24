/**
 * App\Support\Integrations\Vultr\VultrClient: the Vultr API v2 (vultr.com/api). Keys
 * belong to one account.
 *
 *   await new VultrClient(key).all('instances', 'instances');
 */
import type { Response } from '@/server/httpClient';
import { dig, isRow, values } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import { ProviderClient } from '../ProviderClient';

export class VultrClient extends ProviderClient {
    static readonly URL = 'https://api.vultr.com/v2';

    private static readonly PAGE = 500;

    private static readonly MAX_PAGES = 20;

    constructor(private readonly key: string) {
        super();
    }

    protected baseUrl(): string {
        return VultrClient.URL;
    }

    protected providerName(): string {
        return 'Vultr';
    }

    protected headers(): Record<string, string> {
        return { Authorization: 'Bearer ' + this.key };
    }

    protected override providerMessage(response: Response): string | null {
        const message = response.json('error');
        return typeof message === 'string' ? message : null;
    }

    protected override failure(response: Response): IntegrationFailed | null {
        const said = (this.providerMessage(response) ?? '').toLowerCase();
        const status = response.status();

        if (status === 401 && /\bip\b/.test(said)) {
            return IntegrationFailed.hint(this.t('Vultr won’t take this key from this panel’s address. Allow it under Access control in Vultr’s API settings.'), IntegrationFailed.PERMISSION, 401);
        }
        if (status === 401) {
            return new IntegrationFailed(this.t('Vultr turned the API key down. Check it’s copied in full and hasn’t been deleted.'), IntegrationFailed.CREDENTIALS, 401);
        }
        if (status < 500 && said.includes('locked')) {
            return new IntegrationFailed(this.t('Vultr is busy with something else on this server. Try again in a minute.'), IntegrationFailed.CONFLICT, status);
        }

        return null;
    }

    /** Every page of a list, up to ten thousand items. */
    async all(path: string, key: string, query: Record<string, unknown> = {}): Promise<Record<string, unknown>[]> {
        const items: Record<string, unknown>[] = [];
        let cursor: string | null = null;

        for (let i = 0; i < VultrClient.MAX_PAGES; i++) {
            const body = await this.get(path, { ...query, per_page: VultrClient.PAGE, ...(cursor === null ? {} : { cursor }) });
            for (const item of values(body[key])) {
                if (isRow(item)) items.push(item);
            }
            const next = dig(body, 'meta', 'links', 'next');
            if (typeof next !== 'string' || next === '' || next === cursor) break;
            cursor = next;
        }

        return items;
    }
}
