/**
 * App\Support\Integrations\Discord\DiscordApp: the Discord application whoever runs this
 * panel made for it (services.discord: application id, public key, bot token and client
 * secret). Without it, Discord alerts go through the alert webhook only.
 */
import { httpBuildQuery } from '@/server/httpClient';
import { route } from '@/server/http/router';
import { config } from '@/server/laravel/config';
import { rtrim } from '@/server/laravel/php';

const str = (value: unknown): string => (value === null || value === undefined ? '' : String(value)).trim();

export class DiscordApp {
    static readonly API = 'https://discord.com/api/v10';

    /** View Channels, Send Messages, Embed Links and Read Message History: enough to post alerts and edit them. */
    static readonly PERMISSIONS = (1 << 10) | (1 << 11) | (1 << 14) | (1 << 16);

    static configured(): boolean {
        return DiscordApp.applicationId() !== '' && DiscordApp.publicKey() !== '' && DiscordApp.botToken() !== '' && DiscordApp.clientSecret() !== '';
    }

    static applicationId(): string {
        return str(config('services.discord.application_id'));
    }

    static publicKey(): string {
        return str(config('services.discord.public_key'));
    }

    static botToken(): string {
        return str(config('services.discord.bot_token'));
    }

    static clientSecret(): string {
        return str(config('services.discord.client_secret'));
    }

    static redirectUri(): string {
        return rtrim(String(config('app.url') ?? ''), '/') + route('discord.callback', {}, false);
    }

    static interactionsUrl(): string {
        return rtrim(String(config('app.url') ?? ''), '/') + route('discord.interactions', {}, false);
    }

    /** The OAuth2 page that adds the bot (and its commands) to a server the person manages. */
    static installUrl(state: string): string {
        return (
            'https://discord.com/oauth2/authorize?' +
            httpBuildQuery(
                {
                    client_id: DiscordApp.applicationId(),
                    scope: 'bot applications.commands',
                    permissions: String(DiscordApp.PERMISSIONS),
                    integration_type: 0,
                    response_type: 'code',
                    redirect_uri: DiscordApp.redirectUri(),
                    state,
                },
                'RFC3986',
            )
        );
    }
}
