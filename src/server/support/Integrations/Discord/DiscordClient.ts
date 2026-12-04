/**
 * App\Support\Integrations\Discord\DiscordClient: Discord's HTTP API as the panel's bot.
 * One bot serves every workspace; a server (guild) belongs to the one workspace that
 * added it.
 */
import { ConnectionException, Http, type Response } from '@/server/httpClient';
import { config } from '@/server/laravel/config';
import { rtrim } from '@/server/laravel/php';
import { rescue } from '@/server/log';
import { IntegrationFailed } from '../IntegrationFailed';
import { asList, asRecord } from '../php';
import { type Json, ProviderClient } from '../ProviderClient';
import { DiscordApp } from './DiscordApp';

export class DiscordClient extends ProviderClient {
    /** The slash commands each server gets, registered on that server when it's connected. */
    static readonly COMMANDS = [
        { name: 'status', type: 1, description: 'Machines, services and monitors that are down' },
        { name: 'machine', type: 1, description: 'How one machine is doing', options: [{ type: 3, name: 'name', description: 'The machine’s name', required: true, max_length: 120 }] },
        { name: 'checknow', type: 1, description: 'Check a monitor now', options: [{ type: 3, name: 'monitor', description: 'The monitor’s name', required: true, max_length: 120 }] },
        {
            name: 'mute',
            type: 1,
            description: 'Mute a monitor’s alerts for a while',
            options: [
                { type: 3, name: 'monitor', description: 'The monitor’s name', required: true, max_length: 120 },
                {
                    type: 4,
                    name: 'minutes',
                    description: 'How long',
                    required: false,
                    choices: [
                        { name: '30 minutes', value: 30 },
                        { name: '1 hour', value: 60 },
                        { name: '2 hours', value: 120 },
                        { name: '4 hours', value: 240 },
                        { name: '8 hours', value: 480 },
                        { name: '24 hours', value: 1440 },
                    ],
                },
            ],
        },
        { name: 'link', type: 1, description: 'Link your Discord account to your ServerOS account', options: [{ type: 3, name: 'code', description: 'The code from your profile in ServerOS', required: true, max_length: 20 }] },
        { name: 'help', type: 1, description: 'What ServerOS can do here' },
    ];

    protected baseUrl(): string {
        return DiscordApp.API;
    }

    protected providerName(): string {
        return 'Discord';
    }

    protected headers(): Record<string, string> {
        return {
            Authorization: 'Bot ' + DiscordApp.botToken(),
            'User-Agent': 'DiscordBot (' + rtrim(String(config('app.url') ?? ''), '/') + ', 1.0)',
        };
    }

    protected override providerMessage(response: Response): string | null {
        const message = response.json('message');
        return typeof message === 'string' ? message : null;
    }

    protected override failure(response: Response): IntegrationFailed | null {
        switch (response.json('code')) {
            case 50001:
            case 50013:
                return new IntegrationFailed(this.t('The bot isn’t allowed to post there. In Discord, give it View Channel, Send Messages and Embed Links in that channel.'), IntegrationFailed.PERMISSION, response.status());
            case 10003:
                return new IntegrationFailed(this.t('Discord can’t find that channel. It may have been deleted.'), IntegrationFailed.NOT_FOUND, response.status());
            case 10004:
                return new IntegrationFailed(this.t('The bot isn’t in that server any more. Connect Discord again to add it back.'), IntegrationFailed.CREDENTIALS, response.status());
            case 10008:
                return new IntegrationFailed(this.t('Discord can’t find that message. It may have been deleted.'), IntegrationFailed.NOT_FOUND, response.status());
            default:
                return response.status() === 401 ? new IntegrationFailed(this.t('Discord turned the panel’s bot token down. Whoever runs ServerOS needs to check DISCORD_BOT_TOKEN.'), IntegrationFailed.CREDENTIALS, 401) : null;
        }
    }

    async guild(id: string): Promise<Json> {
        return this.get(`guilds/${id}`);
    }

    /** The server's text and announcement channels, in Discord's order. */
    async channels(guild: string): Promise<{ id: string; name: string }[]> {
        const channels = asList(await this.get(`guilds/${guild}/channels`))
            .filter((c) => c !== null && typeof c === 'object' && [0, 5].includes(asRecord(c).type as number))
            .map((c) => asRecord(c));
        channels.sort((a, b) => (Math.trunc(Number(a.position ?? 0)) || 0) - (Math.trunc(Number(b.position ?? 0)) || 0));

        return channels.map((c) => ({ id: String(c.id), name: String(c.name ?? '') }));
    }

    async registerCommands(guild: string): Promise<number> {
        return asList(await this.put('applications/' + DiscordApp.applicationId() + `/guilds/${guild}/commands`, DiscordClient.COMMANDS)).length;
    }

    async removeCommands(guild: string): Promise<void> {
        await this.put('applications/' + DiscordApp.applicationId() + `/guilds/${guild}/commands`, []);
    }

    async leave(guild: string): Promise<void> {
        await this.delete(`users/@me/guilds/${guild}`);
    }

    async postMessage(channel: string, message: Record<string, unknown>): Promise<Json> {
        return this.post(`channels/${channel}/messages`, message);
    }

    async editMessage(channel: string, id: string, message: Record<string, unknown>): Promise<void> {
        await this.patch(`channels/${channel}/messages/${id}`, message);
    }

    async editReply(interactionToken: string, message: Record<string, unknown>): Promise<void> {
        await this.patch('webhooks/' + DiscordApp.applicationId() + `/${interactionToken}/messages/@original`, message);
    }

    /**
     * Swaps the code from the bot invite for the server it was added to. Discord's redirect
     * names a guild_id too, but only the token answer proves it. The access token isn't
     * needed, so it's revoked at once. Null when Discord didn't confirm a guild.
     */
    async exchange(code: string): Promise<Json | null> {
        const form = () => Http.asForm().withBasicAuth(DiscordApp.applicationId(), DiscordApp.clientSecret()).timeout(15).connectTimeout(5);
        let response: Response;
        try {
            response = await form().post(DiscordApp.API + '/oauth2/token', {
                grant_type: 'authorization_code',
                code,
                redirect_uri: DiscordApp.redirectUri(),
            });
        } catch (e) {
            if (e instanceof ConnectionException) {
                throw new IntegrationFailed(this.t(':provider couldn’t be reached. Try again in a few minutes.'), IntegrationFailed.UNAVAILABLE);
            }
            throw e;
        }
        if (!response.successful()) return null;
        const token = response.json('access_token');
        if (typeof token === 'string' && token !== '') {
            await rescue(() => form().post(DiscordApp.API + '/oauth2/token/revoke', { token, token_type_hint: 'access_token' }), null, false);
        }
        const guild = response.json('guild');

        return guild !== null && typeof guild === 'object' && typeof asRecord(guild).id === 'string' ? asRecord(guild) : null;
    }
}
