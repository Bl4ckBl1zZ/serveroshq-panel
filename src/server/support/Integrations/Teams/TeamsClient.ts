/**
 * App\Support\Integrations\Teams\TeamsClient: a Teams channel's Workflows webhook. It
 * takes a message with Adaptive Card attachments and answers 202 with nothing to follow:
 * there's no message id, so a card can't be changed or replied to afterwards.
 */
import { parseStr, type Response } from '@/server/httpClient';
import { __ } from '@/server/laravel/translator';
import { IntegrationFailed } from '../IntegrationFailed';
import { parseUrl } from '../php';
import { ProviderClient } from '../ProviderClient';

/** Office 365 connector webhooks, retired in May 2026. */
const RETIRED = ['webhook.office.com', 'outlook.office.com', 'outlook.office365.com'];

export interface TeamsWebhookParts {
    host: string;
    port?: number;
    path: string;
    query: string;
}

export class TeamsClient extends ProviderClient {
    /** Where Power Automate's HTTP triggers live: the older logic.azure.com, and api.powerplatform.com since late 2025. */
    static readonly HOSTS = ['logic.azure.com', 'api.powerplatform.com'];

    private readonly base: string;
    private readonly path: string;

    constructor(url: string) {
        super();
        const parts = TeamsClient.check(url);
        this.base = 'https://' + parts.host + (parts.port !== undefined ? ':' + parts.port : '');
        this.path = parts.path + '?' + parts.query;
    }

    protected baseUrl(): string {
        return this.base;
    }

    protected providerName(): string {
        return 'Teams';
    }

    protected headers(): Record<string, string> {
        return {};
    }

    /** @throws IntegrationFailed */
    async postCard(message: Record<string, unknown>): Promise<void> {
        await this.post(this.path, message);
    }

    /**
     * The webhook address taken apart, once it's one a Teams workflow made.
     *
     * @throws IntegrationFailed
     */
    static check(url: string): TeamsWebhookParts {
        const parts = parseUrl(url.trim());
        const host = (parts?.host ?? '').toLowerCase();
        const ends = (domains: string[]): boolean => domains.some((d) => host === d || host.endsWith('.' + d));
        if (host !== '' && ends(RETIRED)) {
            throw new IntegrationFailed(
                __('That’s an Office 365 connector webhook, and Teams retired those in May 2026. In the channel, open Workflows, pick “Send webhook alerts to a channel” and paste the link it makes.'),
                IntegrationFailed.CREDENTIALS,
                null,
                'webhook_url',
            );
        }
        if (parts === null || parts.scheme !== 'https' || !ends(TeamsClient.HOSTS) || parts.user !== undefined || typeof parts.path !== 'string') {
            throw new IntegrationFailed(
                __('That isn’t a Teams workflow’s webhook link. It starts with https:// and ends in logic.azure.com or api.powerplatform.com, followed by the workflow’s path.'),
                IntegrationFailed.CREDENTIALS,
                null,
                'webhook_url',
            );
        }
        const query = parseStr(parts.query ?? '');
        if (typeof query.sig !== 'string' || query.sig === '') {
            throw new IntegrationFailed(
                __('The link has no signature, so only people in your Microsoft tenant can call it. In the workflow’s trigger, set who can trigger it to Anyone, save, and copy the link again.'),
                IntegrationFailed.CREDENTIALS,
                null,
                'webhook_url',
            );
        }

        const out: TeamsWebhookParts = { host, path: parts.path, query: parts.query ?? '' };
        if (parts.port !== undefined) out.port = parts.port;
        return out;
    }

    protected override failure(response: Response): IntegrationFailed | null {
        switch (response.status()) {
            case 401:
            case 403:
                return new IntegrationFailed(this.t('The workflow turned the card down. Check who can trigger it is set to Anyone, and that the workflow is on.'), IntegrationFailed.CREDENTIALS, response.status());
            case 404:
                return new IntegrationFailed(this.t('The workflow isn’t there any more. Make it again in the channel’s Workflows, then connect the new link.'), IntegrationFailed.CREDENTIALS, 404);
            case 400:
                return new IntegrationFailed(this.t('The workflow didn’t take the card. If you changed the workflow, make it again from “Send webhook alerts to a channel”.'), IntegrationFailed.INVALID, 400);
            case 413:
                return new IntegrationFailed(this.t('The card was too big for Teams.'), IntegrationFailed.INVALID, 413);
            default:
                return null;
        }
    }

    protected override providerMessage(response: Response): string | null {
        const message = response.json('error.message');
        return typeof message === 'string' ? message : null;
    }
}
