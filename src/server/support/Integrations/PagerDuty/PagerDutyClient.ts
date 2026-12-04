/**
 * App\Support\Integrations\PagerDuty\PagerDutyClient: PagerDuty's Events API v2
 * (developer.pagerduty.com). The routing key goes in each event's body, not a header.
 */
import type { Response } from '@/server/httpClient';
import { IntegrationFailed } from '../IntegrationFailed';
import { type Json, ProviderClient } from '../ProviderClient';

export class PagerDutyClient extends ProviderClient {
    static readonly URL = 'https://events.pagerduty.com/v2';

    protected baseUrl(): string {
        return PagerDutyClient.URL;
    }

    protected providerName(): string {
        return 'PagerDuty';
    }

    protected headers(): Record<string, string> {
        return {};
    }

    protected override providerMessage(response: Response): string | null {
        const errors = response.json('errors');
        if (errors !== null && typeof errors === 'object') {
            const list = Object.values(errors as Record<string, unknown>).filter((e) => ['string', 'number', 'boolean'].includes(typeof e));
            if (Object.keys(errors as object).length > 0) return list.map((e) => (e === true ? '1' : e === false ? '' : String(e))).join(' ');
        }
        const message = response.json('message');
        return typeof message === 'string' ? message : null;
    }

    protected override failure(response: Response): IntegrationFailed | null {
        if (response.status() === 400 && String(this.providerMessage(response) ?? '').toLowerCase().includes('routing')) {
            return new IntegrationFailed(this.t('PagerDuty doesn’t know this routing key. Copy the Integration Key from the service’s Events API v2 integration and connect it again.'), IntegrationFailed.CREDENTIALS, 400);
        }
        return null;
    }

    async enqueue(event: Record<string, unknown>): Promise<Json> {
        return this.post('enqueue', event);
    }
}
