/**
 * App\Support\Integrations\Linear\LinearClient: Linear's GraphQL API. A personal API key
 * goes in the Authorization header as it is. GraphQL errors can come with a 200.
 */
import type { Response } from '@/server/httpClient';
import { rtrim } from '@/server/laravel/php';
import { IntegrationFailed } from '../IntegrationFailed';
import { asRecord } from '../php';
import { type Json, ProviderClient } from '../ProviderClient';

export class LinearClient extends ProviderClient {
    static readonly URL = 'https://api.linear.app';

    constructor(private readonly key: string) {
        super();
    }

    protected baseUrl(): string {
        return LinearClient.URL;
    }

    protected providerName(): string {
        return 'Linear';
    }

    protected headers(): Record<string, string> {
        return { Authorization: this.key };
    }

    protected override providerMessage(response: Response): string | null {
        const errors = response.json('errors');
        return errors !== null && typeof errors === 'object' ? LinearClient.said(errors) : null;
    }

    protected override failure(response: Response): IntegrationFailed | null {
        const errors = response.json('errors');
        return errors !== null && typeof errors === 'object' && Object.keys(errors).length > 0 ? this.fromErrors(errors, response.status()) : null;
    }

    /** @throws IntegrationFailed */
    async query(query: string, variables: Record<string, unknown> = {}): Promise<Json> {
        // variables is always a JSON object ((object) $variables), even when empty.
        const body = await this.post('graphql', { query, variables: Object.keys(variables).length === 0 ? {} : variables });
        const errors = body.errors;
        if (errors !== null && typeof errors === 'object' && Object.keys(errors).length > 0) throw this.fromErrors(errors, 200);

        return body.data !== null && typeof body.data === 'object' ? (body.data as Json) : {};
    }

    private fromErrors(errors: object, status: number): IntegrationFailed {
        const first = asRecord(asRecord(errors)['0']);
        const extensions = asRecord(first.extensions);
        const code = String(extensions.code ?? '').toUpperCase();
        const type = String(extensions.type ?? '').toLowerCase();
        const said = LinearClient.said(errors);

        if (code === 'AUTHENTICATION_ERROR' || type === 'authentication error' || status === 401) {
            return new IntegrationFailed(this.t('Linear turned the API key down. Check it’s copied in full and hasn’t been revoked.'), IntegrationFailed.CREDENTIALS, status);
        }
        if (code === 'FORBIDDEN' || type === 'forbidden' || status === 403) {
            return new IntegrationFailed(this.t('Linear says this key isn’t allowed to do that: :reason', { reason: rtrim(String(said ?? ''), '.') + '.' }), IntegrationFailed.PERMISSION, status);
        }
        if (code === 'RATELIMITED' || status === 429) {
            return new IntegrationFailed(this.t(':provider is limiting requests from this account right now. Try again in a few minutes.'), IntegrationFailed.RATE_LIMITED, status);
        }
        if (status >= 500) return new IntegrationFailed(this.t(':provider isn’t answering properly right now. Try again in a few minutes.'), IntegrationFailed.UNAVAILABLE, status);
        if (String(said ?? '').toLowerCase().includes('not found')) return new IntegrationFailed(this.t(':provider can’t find it. It may have been deleted there.'), IntegrationFailed.NOT_FOUND, status);

        return new IntegrationFailed(said !== null ? this.t('Linear said: :reason', { reason: rtrim(said, '.') + '.' }) : this.t(':provider turned the request down.'), IntegrationFailed.INVALID, status);
    }

    private static said(errors: object): string | null {
        const first = asRecord(asRecord(errors)['0']);
        const message = asRecord(first.extensions).userPresentableMessage ?? first.message ?? null;
        return typeof message === 'string' && message.trim() !== '' ? message.trim() : null;
    }
}
