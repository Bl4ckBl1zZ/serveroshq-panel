/**
 * App\Support\Integrations\Slack\SlackClient: Slack's Web API with the bot token. Slack
 * answers 200 with "ok": false when a call didn't work, so decode() turns its error code
 * into words.
 *
 *   await new SlackClient(token).call('chat.postMessage', { channel, text });
 */
import { ConnectionException, Http, type Response } from '@/server/httpClient';
import { __, type Replace } from '@/server/laravel/translator';
import { IntegrationFailed } from '../IntegrationFailed';
import { parseUrl } from '../php';
import { type Json, ProviderClient } from '../ProviderClient';
import { SlackApp } from './SlackApp';

export class SlackClient extends ProviderClient {
    static readonly URL = 'https://slack.com/api';

    constructor(private readonly token: string = '') {
        super();
    }

    protected baseUrl(): string {
        return SlackClient.URL;
    }

    protected providerName(): string {
        return 'Slack';
    }

    protected headers(): Record<string, string> {
        return this.token === '' ? {} : { Authorization: 'Bearer ' + this.token };
    }

    async call(method: string, args: Record<string, unknown> = {}): Promise<Json> {
        return this.post(method, args);
    }

    async read(method: string, query: Record<string, unknown> = {}): Promise<Json> {
        return this.get(method, query);
    }

    /**
     * Swaps the code Slack sent back for the workspace's bot token (oauth.v2.access, with
     * the app's id and secret as HTTP Basic auth).
     *
     * @throws IntegrationFailed
     */
    async exchange(code: string, redirect: string): Promise<Json> {
        let response: Response;
        try {
            response = await Http.asForm()
                .acceptJson()
                .withBasicAuth(SlackApp.clientId(), SlackApp.clientSecret())
                .timeout(15)
                .connectTimeout(5)
                .post(SlackClient.URL + '/oauth.v2.access', { code, redirect_uri: redirect });
        } catch (e) {
            if (e instanceof ConnectionException) {
                throw new IntegrationFailed(this.t(':provider couldn’t be reached. Try again in a few minutes.'), IntegrationFailed.UNAVAILABLE);
            }
            throw e;
        }
        if (response.failed()) {
            throw new IntegrationFailed(this.t(':provider isn’t answering properly right now. Try again in a few minutes.'), IntegrationFailed.UNAVAILABLE, response.status());
        }

        return this.decode(response);
    }

    /**
     * Answers an interaction or a command through its response_url, which Slack keeps for
     * 30 minutes and five uses. Only Slack's own address is ever posted to. Returns
     * whether Slack took it.
     */
    static async respond(url: string, message: Record<string, unknown>): Promise<boolean> {
        if (!SlackClient.isResponseUrl(url)) return false;
        try {
            return (await Http.timeout(8).withOptions({ allow_redirects: false }).asJson().post(url, message)).successful();
        } catch {
            return false;
        }
    }

    static isResponseUrl(url: string): boolean {
        const parts = parseUrl(url);

        return (
            parts !== null &&
            parts.scheme === 'https' &&
            (parts.host ?? '').toLowerCase() === 'hooks.slack.com' &&
            parts.port === undefined &&
            parts.user === undefined &&
            (parts.path ?? '').startsWith('/')
        );
    }

    protected override decode(response: Response): Json {
        const raw = response.json();
        const json = raw !== null && typeof raw === 'object' ? (raw as Json) : {};
        if (json.ok !== true) {
            throw SlackClient.refused(String(json.error ?? 'unknown_error'), typeof json.needed === 'string' ? json.needed : null);
        }

        return json;
    }

    /** Slack's error code, in words a person can act on. */
    static refused(error: string, needed: string | null = null): IntegrationFailed {
        const t = (text: string, replace: Replace = {}): string => __(text, replace);
        switch (error) {
            case 'invalid_auth':
            case 'not_authed':
            case 'account_inactive':
            case 'token_revoked':
            case 'token_expired':
            case 'no_permission':
            case 'team_access_not_granted':
                return new IntegrationFailed(t('Slack turned the app’s token down. The app may have been removed from Slack. Connect Slack again.'), IntegrationFailed.CREDENTIALS);
            case 'missing_scope':
                return new IntegrationFailed(
                    needed === null
                        ? t('The ServerOS app in Slack is missing a permission it needs. Connect Slack again to grant it.')
                        : t('The ServerOS app in Slack is missing a permission it needs (:scope). Connect Slack again to grant it.', { scope: needed }),
                    IntegrationFailed.PERMISSION,
                );
            case 'not_in_channel':
                return new IntegrationFailed(t('The ServerOS app isn’t in that channel. Invite it with /invite @ServerOS in the channel, then try again.'), IntegrationFailed.INVALID, null, 'channel');
            case 'channel_not_found':
            case 'is_archived':
            case 'is_inactive':
                return new IntegrationFailed(t('Slack can’t find that channel any more. It may have been archived or deleted. Pick another one.'), IntegrationFailed.NOT_FOUND, null, 'channel');
            case 'message_not_found':
            case 'cant_update_message':
            case 'edit_window_closed':
                return new IntegrationFailed(t('Slack can’t change that message any more. It may have been deleted.'), IntegrationFailed.NOT_FOUND);
            case 'ratelimited':
                return new IntegrationFailed(t('Slack is limiting requests from this app right now. Try again in a minute.'), IntegrationFailed.RATE_LIMITED);
            case 'fatal_error':
            case 'internal_error':
            case 'service_unavailable':
            case 'request_timeout':
                return new IntegrationFailed(t('Slack isn’t answering properly right now. Try again in a few minutes.'), IntegrationFailed.UNAVAILABLE);
            case 'invalid_code':
            case 'bad_redirect_uri':
            case 'oauth_authorization_url_mismatch':
                return new IntegrationFailed(t('Slack didn’t accept the sign-in. Start connecting again.'), IntegrationFailed.CREDENTIALS);
            case 'invalid_client_id':
            case 'bad_client_secret':
                return new IntegrationFailed(t('Slack doesn’t know this install’s app. Whoever runs ServerOS should check SLACK_CLIENT_ID and SLACK_CLIENT_SECRET.'), IntegrationFailed.CREDENTIALS);
            default:
                return new IntegrationFailed(t('Slack said :error.', { error }), IntegrationFailed.INVALID);
        }
    }
}
