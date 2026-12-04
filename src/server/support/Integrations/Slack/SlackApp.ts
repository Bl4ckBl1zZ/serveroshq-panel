/**
 * App\Support\Integrations\Slack\SlackApp: the Slack app this install connects Slack
 * workspaces through: its keys (config services.slack_app) and the addresses Slack calls
 * back on, which the app's manifest lists (docs/integrations.md).
 */
import { httpBuildQuery } from '@/server/httpClient';
import { route } from '@/server/http/router';
import { config } from '@/server/laravel/config';

const str = (value: unknown): string => (value === null || value === undefined ? '' : String(value)).trim();

export class SlackApp {
    /** What the bot token may do: post and edit its own messages, take /serveros, and list channels to pick from. */
    static readonly SCOPES = ['chat:write', 'commands', 'channels:read', 'groups:read'];

    /** Only to link Slack people to members by their email; without them people link with a one-time link instead. */
    static readonly EMAIL_SCOPES = ['users:read', 'users:read.email'];

    static readonly COMMAND = '/serveros';

    static configured(): boolean {
        return SlackApp.clientId() !== '' && SlackApp.clientSecret() !== '' && SlackApp.signingSecret() !== '';
    }

    static clientId(): string {
        return str(config('services.slack_app.client_id'));
    }

    static clientSecret(): string {
        return str(config('services.slack_app.client_secret'));
    }

    static signingSecret(): string {
        return str(config('services.slack_app.signing_secret'));
    }

    static redirectUrl(): string {
        return route('integrations.oauth.callback', { provider: 'slack' });
    }

    static interactivityUrl(): string {
        return route('slack.interactivity');
    }

    static commandsUrl(): string {
        return route('slack.commands');
    }

    static authorizeUrl(state: string): string {
        return (
            'https://slack.com/oauth/v2/authorize?' +
            httpBuildQuery({
                client_id: SlackApp.clientId(),
                scope: [...SlackApp.SCOPES, ...SlackApp.EMAIL_SCOPES].join(','),
                redirect_uri: SlackApp.redirectUrl(),
                state,
            })
        );
    }

    /** The app manifest for this install, to paste into api.slack.com/apps. */
    static manifest(): Record<string, unknown> {
        return {
            display_information: {
                name: 'ServerOS',
                description: 'Alerts, deploys and /serveros for your machines.',
                background_color: '#02030e',
            },
            features: {
                bot_user: { display_name: 'ServerOS', always_online: false },
                slash_commands: [
                    {
                        command: SlackApp.COMMAND,
                        url: SlackApp.commandsUrl(),
                        description: 'Machines, services and deploys',
                        usage_hint: 'status | machine <name> | deploy <app> | help',
                        should_escape: false,
                    },
                ],
            },
            oauth_config: {
                redirect_urls: [SlackApp.redirectUrl()],
                scopes: { bot: [...SlackApp.SCOPES, ...SlackApp.EMAIL_SCOPES] },
            },
            settings: {
                interactivity: { is_enabled: true, request_url: SlackApp.interactivityUrl() },
                org_deploy_enabled: false,
                socket_mode_enabled: false,
                token_rotation_enabled: false,
            },
        };
    }
}
