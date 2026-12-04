/**
 * App\Support\Integrations\Cloudflare\CloudflareClient: the Cloudflare API v4
 * (developers.cloudflare.com/api), with a scoped API token. Every answer is wrapped in
 * {success, errors, result, result_info}.
 */
import type { Response } from '@/server/httpClient';
import { rtrim } from '@/server/laravel/php';
import { IntegrationFailed } from '../IntegrationFailed';
import { asList, asRecord } from '../php';
import { type Json, ProviderClient } from '../ProviderClient';

export class CloudflareClient extends ProviderClient {
    static readonly URL = 'https://api.cloudflare.com/client/v4';

    private static readonly PAGE = 50;
    private static readonly MAX_PAGES = 20;

    constructor(private readonly token: string) {
        super();
    }

    protected baseUrl(): string {
        return CloudflareClient.URL;
    }

    protected providerName(): string {
        return 'Cloudflare';
    }

    protected headers(): Record<string, string> {
        return { Authorization: 'Bearer ' + this.token };
    }

    protected override providerMessage(response: Response): string | null {
        const messages = asList(response.json('errors', []))
            .map((error) => (error !== null && typeof error === 'object' && typeof asRecord(error).message === 'string' ? (asRecord(error).message as string) : null))
            .filter((m): m is string => m !== null && m !== '');

        return messages.length === 0 ? null : messages.join(' ');
    }

    protected override failure(response: Response): IntegrationFailed | null {
        const codes = asList(response.json('errors', [])).map((error) => (error !== null && typeof error === 'object' ? Math.trunc(Number(asRecord(error).code ?? 0)) || 0 : 0));
        const said = this.providerMessage(response);
        const has = (list: number[]) => codes.some((c) => list.includes(c));

        if (has([1000, 6003, 6111, 9106])) {
            return new IntegrationFailed(this.t(':provider turned the token down. Check it’s copied in full and hasn’t been deleted.'), IntegrationFailed.CREDENTIALS, response.status());
        }
        if (has([9109, 10000])) {
            return new IntegrationFailed(this.t('Cloudflare says this token isn’t allowed to do that. Give it Zone Read, DNS Edit and Cache Purge for this zone.'), IntegrationFailed.PERMISSION, response.status());
        }
        if (has([81053, 81057, 81058])) {
            return new IntegrationFailed(this.t('Cloudflare already has a record with that name: :reason', { reason: rtrim(String(said ?? ''), '.') + '.' }), IntegrationFailed.CONFLICT, response.status());
        }

        return null;
    }

    protected override async send(method: string, path: string, options: Record<string, unknown>): Promise<Json> {
        const body = await super.send(method, path, options);
        if ((body.success ?? true) === false) {
            const said = asList(body.errors ?? [])
                .map((e) => (e !== null && typeof e === 'object' ? String(asRecord(e).message ?? '') : ''))
                .filter((m) => m !== '')
                .join(' ');

            throw new IntegrationFailed(said !== '' ? said : this.t(':provider turned the request down.'));
        }

        return body;
    }

    /** Every page of a list, up to a thousand items. */
    async all(path: string, query: Record<string, unknown> = {}): Promise<Json[]> {
        const items: Json[] = [];
        for (let page = 1; page <= CloudflareClient.MAX_PAGES; page++) {
            const body = await this.get(path, { ...query, page, per_page: CloudflareClient.PAGE });
            for (const item of asList(body.result ?? [])) {
                if (item !== null && typeof item === 'object') items.push(item as Json);
            }
            const pages = asRecord(body.result_info).total_pages;
            if (typeof pages !== 'number' || !Number.isInteger(pages) || page >= pages) break;
        }

        return items;
    }
}
