/**
 * Railway's public GraphQL API (https://backboard.railway.com/graphql/v2), with an account
 * or workspace token as a Bearer token. Errors come back in `errors`, usually with a 200:
 * a token that can't reach something gets "Not Authorized", a document with a mistake a 400.
 *
 * Railway says queries are safe to send again and mutations aren't once a reply came back,
 * so query() is tried again like a GET (connection errors, 5xx, a short 429) and mutate()
 * like any POST (only a 429). Which rule applies is read from the document each request
 * carries, so one client can run both at once.
 *
 *   const data = await new RailwayClient(token).query(RailwayTokenContext);
 */
import type { PendingRequest, Request, Response } from '@/server/httpClient';
import { rtrim } from '@/server/laravel/php';
import { IntegrationFailed } from '../IntegrationFailed';
import { asList, asRecord, mbSubstr } from '../php';
import { type Json, ProviderClient } from '../ProviderClient';
import { readsOnly } from './RailwayQueries';

export class RailwayClient extends ProviderClient {
    static readonly URL = 'https://backboard.railway.com';

    static readonly PATH = 'graphql/v2';

    constructor(private readonly token: string) {
        super();
    }

    protected baseUrl(): string {
        return RailwayClient.URL;
    }

    protected providerName(): string {
        return 'Railway';
    }

    protected headers(): Record<string, string> {
        return { Authorization: 'Bearer ' + this.token };
    }

    /** Runs a query and returns its `data`. @throws IntegrationFailed */
    async query(document: string, variables: Record<string, unknown> = {}): Promise<Json> {
        if (!readsOnly(document)) throw new Error('RailwayClient.query() only runs queries. Use mutate() for a mutation.');

        return this.graphql(document, variables);
    }

    /** Runs a mutation and returns its `data`. Only a 429 is tried again, so it never runs twice. @throws IntegrationFailed */
    async mutate(document: string, variables: Record<string, unknown> = {}): Promise<Json> {
        if (readsOnly(document)) throw new Error('RailwayClient.mutate() only runs mutations. Use query() for a query.');

        return this.graphql(document, variables);
    }

    private async graphql(document: string, variables: Record<string, unknown>): Promise<Json> {
        const body = await this.post(RailwayClient.PATH, { query: document, variables });
        const errors = asList(body.errors);
        if (errors.length > 0) throw this.fromErrors(errors, 200);

        return body.data !== null && typeof body.data === 'object' ? (body.data as Json) : {};
    }

    protected override request(): PendingRequest {
        return super.request().retry(
            RailwayClient.TRIES,
            (attempt: number, e: Error) => this.backoff(attempt, e),
            (e: Error, pending: PendingRequest) => this.retryable(e, RailwayClient.reads(pending.request) ? 'GET' : 'POST'),
            false,
        );
    }

    protected override failure(response: Response): IntegrationFailed | null {
        const errors = asList(response.json('errors'));

        return errors.length > 0 ? this.fromErrors(errors, response.status()) : null;
    }

    private fromErrors(errors: unknown[], status: number): IntegrationFailed {
        const first = asRecord(errors[0]);
        const code = String(asRecord(first.extensions).code ?? '').toUpperCase();
        const said = typeof first.message === 'string' ? first.message.trim() : '';
        const lower = said.toLowerCase();

        if (lower.startsWith('not authorized')) {
            return new IntegrationFailed(this.t('Railway says this token can’t reach that. Use an account token, or a workspace token that can see it.'), IntegrationFailed.PERMISSION, status);
        }
        if (status === 401) {
            return new IntegrationFailed(this.t(':provider turned the token down. Check it’s copied in full and hasn’t been deleted.'), IntegrationFailed.CREDENTIALS, status);
        }
        if (status === 429 || code === 'RATE_LIMITED' || lower.includes('rate limit')) {
            return new IntegrationFailed(this.t(':provider is limiting requests from this account right now. Try again in a few minutes.'), IntegrationFailed.RATE_LIMITED, status);
        }
        if (status >= 500) {
            return new IntegrationFailed(this.t(':provider isn’t answering properly right now. Try again in a few minutes.'), IntegrationFailed.UNAVAILABLE, status);
        }
        if (lower.includes('not found')) {
            return new IntegrationFailed(this.t(':provider can’t find it. It may have been deleted there.'), IntegrationFailed.NOT_FOUND, status);
        }

        return new IntegrationFailed(
            said !== '' ? this.t('Railway said: :reason', { reason: rtrim(mbSubstr(said, 0, 300), '.') + '.' }) : this.t(':provider turned the request down.'),
            IntegrationFailed.INVALID,
            status,
        );
    }

    /** Whether the request sent a query, by the document in its body. */
    private static reads(request: Request | null): boolean {
        if (request === null) return false;
        let document: unknown = null;
        try {
            document = asRecord(JSON.parse(request.body())).query;
        } catch {
            return false;
        }

        return typeof document === 'string' && readsOnly(document);
    }
}
