/**
 * App\Support\Integrations\R2\R2Client (app/Support/Integrations/R2/R2Client.php): the
 * Cloudflare API v4's R2, token and GraphQL Analytics endpoints, with an API token. A bucket
 * in a jurisdiction (eu) is only found with the cf-r2-jurisdiction header, so calls about one
 * name it.
 *
 *   await new R2Client(token).all('accounts');
 */
import type { Response } from '@/server/httpClient';
import { IntegrationFailed } from '../IntegrationFailed';
import { type Json, ProviderClient } from '../ProviderClient';

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);
const values = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRow(value) ? Object.values(value) : []);

export class R2Client extends ProviderClient {
    static readonly URL = 'https://api.cloudflare.com/client/v4';

    private static readonly PAGE = 50;

    private static readonly MAX_PAGES = 20;

    constructor(private readonly token: string) {
        super();
    }

    protected baseUrl(): string {
        return R2Client.URL;
    }

    protected providerName(): string {
        return 'Cloudflare';
    }

    protected headers(): Record<string, string> {
        return { Authorization: 'Bearer ' + this.token };
    }

    protected override providerMessage(response: Response): string | null {
        const messages = values(response.json('errors') ?? [])
            .map((error) => (isRow(error) && typeof error.message === 'string' ? error.message : null))
            .filter((message): message is string => message !== null && message !== '');

        return messages.length === 0 ? null : messages.join(' ');
    }

    protected override failure(response: Response): IntegrationFailed | null {
        const codes = R2Client.codes(values(response.json('errors') ?? []));
        const status = response.status();
        const any = (list: number[]) => codes.some((code) => list.includes(code));

        if (any([1000, 6003, 6111, 9106])) return new IntegrationFailed(this.t(':provider turned the token down. Check it’s copied in full and hasn’t been deleted.'), IntegrationFailed.CREDENTIALS, status);
        if (any([10042])) return new IntegrationFailed(this.t('R2 isn’t turned on for this Cloudflare account yet. Open R2 in the Cloudflare dashboard and turn it on first.'), IntegrationFailed.PERMISSION, status);
        if (any([10004]) || status === 409) return new IntegrationFailed(this.t('That bucket name is taken in this account.'), IntegrationFailed.CONFLICT, status);
        if (any([9109, 10000]) || status === 403) return IntegrationFailed.hint(this.t('Cloudflare says this token isn’t allowed to do that. Give it Account › Workers R2 Storage › Edit.'), IntegrationFailed.PERMISSION, status);

        return null;
    }

    protected override async send(method: string, path: string, options: Record<string, unknown>): Promise<Json> {
        const body = await super.send(method, path, options);
        if ((body.success ?? true) === false) {
            const errors = values(body.errors ?? []);
            const codes = R2Client.codes(errors);
            const said = errors
                .map((e) => (isRow(e) ? String(e.message ?? '') : ''))
                .filter((m) => m !== '')
                .join(' ');

            throw codes.includes(10004)
                ? new IntegrationFailed(this.t('That bucket name is taken in this account.'), IntegrationFailed.CONFLICT)
                : new IntegrationFailed(said !== '' ? said : this.t(':provider turned the request down.'));
        }

        return body;
    }

    /** A call about one bucket, in its jurisdiction. */
    async inJurisdiction(method: string, path: string, jurisdiction: string | null, body: Record<string, unknown> | null = null, query: Record<string, unknown> = {}): Promise<Json> {
        const options: Record<string, unknown> = {};
        if (jurisdiction !== null && jurisdiction !== 'default') {
            options.headers = { 'cf-r2-jurisdiction': jurisdiction };
        }
        if (body !== null) options.json = body;
        if (Object.keys(query).length > 0) options.query = query;

        return this.send(method, path, options);
    }

    /** A GraphQL Analytics query. Its errors come back in a 200, so they're turned into IntegrationFailed here. */
    async graphql(query: string, variables: Record<string, unknown>): Promise<Json> {
        const body = await this.post('graphql', { query, variables });
        const errors = values(body.errors ?? []).filter((e) => Boolean(e));
        if (errors.length > 0) {
            const said = errors
                .map((e) => (isRow(e) ? String(e.message ?? '') : ''))
                .join(' ')
                .toLowerCase();

            throw new IntegrationFailed(
                said.includes('authoriz') || said.includes('permission') || said.includes('access')
                    ? this.t('Give the token Account › Account Analytics › Read to see how much is stored here.')
                    : this.t('Cloudflare couldn’t say how much is stored right now.'),
                IntegrationFailed.PERMISSION,
            );
        }

        return isRow(body.data) ? body.data : {};
    }

    /** Every page of a list, up to a thousand items. */
    async all(path: string, query: Record<string, unknown> = {}): Promise<Row[]> {
        const items: Row[] = [];

        for (let page = 1; page <= R2Client.MAX_PAGES; page++) {
            const body = await this.get(path, { ...query, page, per_page: R2Client.PAGE });
            for (const item of values(body.result ?? [])) {
                if (isRow(item)) items.push(item);
            }
            const pages = isRow(body.result_info) ? body.result_info.total_pages : null;
            if (typeof pages !== 'number' || !Number.isInteger(pages) || page >= pages) break;
        }

        return items;
    }

    private static codes(errors: unknown[]): number[] {
        return errors.map((error) => (isRow(error) ? Math.trunc(Number(error.code ?? 0)) || 0 : 0));
    }
}
