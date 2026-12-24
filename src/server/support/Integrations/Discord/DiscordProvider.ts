/**
 * App\Support\Integrations\Discord\DiscordProvider: a Discord server (guild) the panel's
 * bot was added to. Connecting is the bot invite (DiscordConnectionController), so
 * there's no form: the account is the server's id, checked and its commands registered
 * with the bot.
 */
import { now } from '@/server/laravel/clock';
import { transChoice } from '@/server/laravel/translator';
import { ChatIdentity } from '@/server/models/ChatIdentity';
import { ChatPost } from '@/server/models/ChatPost';
import type { Integration } from '@/server/models/Integration';
import { Capability } from '../Capability';
import { ConnectedAccount } from '../ConnectedAccount';
import type { ConnectField } from '../ConnectField';
import type { HasAccountPage } from '../HasAccountPage';
import { IntegrationFailed } from '../IntegrationFailed';
import { mbSubstr } from '../php';
import { Provider, type ProviderContract } from '../Provider';
import { DiscordApp } from './DiscordApp';
import { DiscordChat } from './DiscordChat';
import { DiscordClient } from './DiscordClient';

export class DiscordProvider extends Provider implements HasAccountPage {
    override readonly contracts: readonly ProviderContract[] = ['HasAccountPage'];

    key(): string {
        return 'discord';
    }

    name(): string {
        return 'Discord';
    }

    fields(): ConnectField[] {
        return [];
    }

    capabilities(): Capability[] {
        return [Capability.ChannelAlerts, Capability.AlertButtons, Capability.ChatCommands, Capability.DeployNotices];
    }

    override multipleAccounts(): boolean {
        return false;
    }

    override available(): boolean {
        return DiscordApp.configured();
    }

    override unavailableNote(): string {
        return Provider.t('Alerts go through a Discord webhook here. Buttons and commands need a Discord app set up on this ServerOS install.');
    }

    override connectPath(): string | null {
        return DiscordApp.configured() ? '/integrations/discord/install' : null;
    }

    override describe(capability: Capability): string {
        switch (capability) {
            case Capability.ChannelAlerts:
                return Provider.t('Posts each alert to the channel you pick, and edits it to say it’s fixed when it’s back.');
            case Capability.AlertButtons:
                return Provider.t('Check now, Restart the service and Mute 1 hour run as the person who presses them, once they’ve linked their Discord account and when their role can manage machines.');
            case Capability.DeployNotices:
                return Provider.t('Posts each finished deploy to the channel you pick for deploys.');
            default:
                return capability.description();
        }
    }

    /** Checks the bot is still in the server, and registers its commands there again. */
    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const guild = String(credentials.guild_id ?? '');
        if (!/^\d{5,25}$/.test(guild)) {
            throw new IntegrationFailed(Provider.t('That isn’t a Discord server.'), IntegrationFailed.INVALID);
        }
        const client = new DiscordClient();
        const found = await client.guild(guild);
        const commands = await client.registerCommands(guild);

        return new ConnectedAccount(String(found.name ?? 'Discord'), {
            guild: mbSubstr(String(found.name ?? ''), 0, 100),
            commands,
            commands_at: now().toIso8601String(),
        });
    }

    override async summary(integration: Integration): Promise<string> {
        const alerts = integration.setting('alerts_name');
        return typeof alerts === 'string' && alerts !== '' ? Provider.t('Alerts to #:channel', { channel: alerts }) : Provider.t('Pick a channel for alerts');
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const none = Provider.t('Not picked');
        return [
            { label: Provider.t('Server'), value: String(integration.meta?.guild ?? integration.label) },
            { label: Provider.t('Alerts'), value: DiscordProvider.channel(integration, 'alerts') ?? none },
            { label: Provider.t('Deploys'), value: DiscordProvider.channel(integration, 'deploys') ?? none },
            { label: Provider.t('Linked members'), value: String(await DiscordProvider.linked(integration)) },
        ];
    }

    override async usage(integration: Integration): Promise<string[]> {
        const alerts = DiscordProvider.channel(integration, 'alerts');
        const deploys = DiscordProvider.channel(integration, 'deploys');
        const linked = await DiscordProvider.linked(integration);
        const posted = await ChatPost.query().where('integration_id', integration.id).where('created_at', '>=', now().subDays(7)).count();

        return [
            alerts === null
                ? Provider.t('Alerts don’t go to Discord yet: pick a channel for them.')
                : Provider.t('Alerts go to :channel with buttons to check, restart and mute, and are edited when they’re fixed.', { channel: alerts }),
            deploys === null ? null : Provider.t('Each finished deploy is posted to :channel.', { channel: deploys }),
            (Math.trunc(Number(integration.meta?.commands ?? 0)) || 0) > 0 ? Provider.t('/status, /machine, /checknow and /mute work in the server.') : Provider.t('The server’s commands aren’t registered. Check again to register them.'),
            linked === 0
                ? Provider.t('No member has linked their Discord account yet, so the buttons refuse everyone.')
                : linked === 1
                  ? Provider.t('1 member has linked their Discord account.')
                  : Provider.t(':count members have linked their Discord accounts.', { count: linked }),
            posted > 0 ? transChoice(':count alert posted in the last 7 days.|:count alerts posted in the last 7 days.', posted, { count: posted }) : null,
        ].filter((line): line is string => line !== null && line !== '');
    }

    override async dependents(integration: Integration): Promise<string[]> {
        const out: string[] = [];
        const alerts = DiscordProvider.channel(integration, 'alerts');
        if (alerts !== null) out.push(Provider.t('Alerts stop going to :channel.', { channel: alerts }));
        const linked = await DiscordProvider.linked(integration);
        if (linked > 0) out.push(transChoice(':count linked Discord account is unlinked.|:count linked Discord accounts are unlinked.', linked, { count: linked }));
        return out;
    }

    override async disconnect(integration: Integration): Promise<string> {
        const guild = integration.credential('guild_id');
        await ChatIdentity.query().where('workspace_id', integration.workspace_id).where('chat', 'discord').delete();
        try {
            const client = new DiscordClient();
            await client.removeCommands(guild);
            await client.leave(guild);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            return Provider.t('Disconnected :name. Discord didn’t answer, so remove the bot from the server in Discord.', { name: integration.label });
        }

        return Provider.t('Disconnected :name. The bot left the server and its commands are gone.', { name: integration.label });
    }

    async accountPage(integration: Integration): Promise<Record<string, unknown>> {
        return DiscordChat.accountProps(integration);
    }

    static channel(integration: Integration, which: string): string | null {
        const name = integration.setting(which + '_name');
        return typeof name === 'string' && name !== '' && typeof integration.setting(which) === 'string' ? '#' + name : null;
    }

    private static async linked(integration: Integration): Promise<number> {
        return ChatIdentity.query().where('workspace_id', integration.workspace_id).where('chat', 'discord').scope('ofMembers').count();
    }
}
