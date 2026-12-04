/**
 * App\Support\Integrations\Sentry\SentryClient: Sentry's web API (docs.sentry.io/api).
 * Organization calls go to the organization's region (us.sentry.io, de.sentry.io) once
 * it's known.
 */
import type { Response } from '@/server/httpClient';
import { IntegrationFailed } from '../IntegrationFailed';
import { ProviderClient } from '../ProviderClient';

export class SentryClient extends ProviderClient {
    static readonly URL = 'https://sentry.io';

    constructor(
        private readonly token: string,
        private readonly base: string = SentryClient.URL,
    ) {
        super();
    }

    protected baseUrl(): string {
        return this.base.replace(/\/+$/, '') + '/api/0';
    }

    protected providerName(): string {
        return 'Sentry';
    }

    protected headers(): Record<string, string> {
        return { Authorization: 'Bearer ' + this.token };
    }

    protected override providerMessage(response: Response): string | null {
        const detail = response.json('detail');
        if (typeof detail === 'string') return detail;
        const body = response.json();
        if (body !== null && typeof body === 'object') {
            for (const [field, errors] of Object.entries(body as Record<string, unknown>)) {
                if (Array.isArray(errors) && typeof errors[0] === 'string') return `${field}: ${errors[0]}`;
            }
        }

        return null;
    }

    protected override failure(response: Response): IntegrationFailed | null {
        return response.status() === 403
            ? new IntegrationFailed(this.t('Sentry says this token can’t do that. Make one with the project:read, project:releases and org:read scopes.'), IntegrationFailed.PERMISSION, 403)
            : null;
    }
}
