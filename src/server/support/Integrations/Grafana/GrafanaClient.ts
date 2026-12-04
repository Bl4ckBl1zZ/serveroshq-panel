/**
 * App\Support\Integrations\Grafana\GrafanaClient: Grafana's HTTP API, on Grafana Cloud or
 * self-hosted, signed in with a service account token. The address is pinned for every
 * request (PinnedAddress).
 */
import type { PendingRequest, Response } from '@/server/httpClient';
import { IntegrationFailed } from '../IntegrationFailed';
import { PinnedAddress } from '../PinnedAddress';
import { type Json, ProviderClient } from '../ProviderClient';

export class GrafanaClient extends ProviderClient {
    private pinned: Record<string, unknown> = {};

    constructor(
        private readonly address: string,
        private readonly token: string,
    ) {
        super();
    }

    /** The address as it's kept, from what was typed (an /api on the end is dropped). */
    static normalise(url: string | null | undefined): string | null {
        return PinnedAddress.normalise(url ?? null, '#/api$#');
    }

    static cloud(address: string): boolean {
        return PinnedAddress.host(address).endsWith('.grafana.net');
    }

    protected baseUrl(): string {
        return this.address + '/api';
    }

    protected providerName(): string {
        return 'Grafana';
    }

    protected headers(): Record<string, string> {
        return this.token === '' ? { 'User-Agent': 'ServerOS' } : { Authorization: 'Bearer ' + this.token, 'User-Agent': 'ServerOS' };
    }

    protected override providerMessage(response: Response): string | null {
        const message = response.json('message');

        return typeof message === 'string' && message.trim() !== '' ? message.trim() : null;
    }

    protected override failure(response: Response): IntegrationFailed | null {
        if (response.status() === 403) {
            return new IntegrationFailed(
                this.t('Grafana says this token isn’t allowed to do that. Give its service account the Editor role (Admin to list data sources).'),
                IntegrationFailed.PERMISSION,
                403,
            );
        }
        if (response.status() === 412) {
            return new IntegrationFailed(this.t('Grafana has another dashboard by that name in the folder. Rename it there, then try again.'), IntegrationFailed.CONFLICT, 412);
        }

        return null;
    }

    protected override request(): PendingRequest {
        return super.request().withOptions(this.pinned);
    }

    protected override async send(method: string, path: string, options: Record<string, unknown>): Promise<Json> {
        this.pinned = await PinnedAddress.options(this.address);

        return super.send(method, path, options);
    }
}
