/**
 * App\Support\Integrations\Discord\DiscordInteractions: interactions Discord sends to the
 * panel (already checked against the app's public key): the slash commands and the
 * buttons on alerts. The answer is the HTTP response, within Discord's three seconds; a
 * check's result follows by editing that answer.
 */
import { Cache } from '@/server/laravel/cache';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Log } from '@/server/log';
import { ChatPost } from '@/server/models/ChatPost';
import { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { chatActionFrom } from '../Chat/ChatAction';
import { ChatCommands } from '../Chat/ChatCommands';
import { ChatLinks } from '../Chat/ChatLinks';
import { IntegrationFailed } from '../IntegrationFailed';
import { asList, asRecord, mbSubstr } from '../php';
import { DiscordChat } from './DiscordChat';
import { DiscordClient } from './DiscordClient';

const PING = 1;
const COMMAND = 2;
const COMPONENT = 3;
const PONG = 1;
const REPLY = 4;
const EPHEMERAL = 64;

export class DiscordInteractions {
    static readonly KEY = 'App\\Support\\Integrations\\Discord\\DiscordInteractions';

    static readonly CHAT = 'discord';

    constructor(private readonly commands: ChatCommands = ChatCommands.make()) {}

    static make(): DiscordInteractions {
        return app.make<DiscordInteractions>(DiscordInteractions.KEY, () => new DiscordInteractions());
    }

    /** The response, or null for one seen already. */
    async handle(interaction: Record<string, unknown>): Promise<Record<string, unknown> | null> {
        const type = interaction.type ?? null;
        if (type === PING) return { type: PONG };
        if (type !== COMMAND && type !== COMPONENT) return DiscordInteractions.reply('ServerOS doesn’t know that one.');

        const id = String(interaction.id ?? '');
        if (id === '' || !(await Cache.add('discord-interaction:' + id, true, now().addMinutes(15)))) return null;

        const guild = typeof interaction.guild_id === 'string' ? interaction.guild_id : null;
        const integration =
            guild === null ? null : await Integration.query().where('provider', 'discord').where('fingerprint', Integration.fingerprintOf('discord', { guild_id: guild })).with('workspace').first();
        if (integration === null) return DiscordInteractions.reply('This server isn’t connected to ServerOS. Connect it from Integrations in ServerOS.');

        const workspace = await integration.related<Workspace>('workspace');
        const person = asRecord(asRecord(interaction.member).user ?? interaction.user ?? {});
        const personId = String(person.id ?? '');
        const user = personId === '' ? null : await ChatLinks.member(workspace, DiscordInteractions.CHAT, personId);
        const sees = user !== null || (typeof interaction.channel_id === 'string' && interaction.channel_id === integration.setting('alerts'));
        const token = String(interaction.token ?? '');

        if (type === COMPONENT) return this.button(workspace, asRecord(interaction.data ?? {}), user, token);

        const data = asRecord(interaction.data ?? {});
        const options: Record<string, unknown> = {};
        for (const option of asList(data.options ?? [])) {
            const o = asRecord(option);
            if (option !== null && typeof option === 'object' && typeof o.name === 'string') options[o.name] = o.value ?? null;
        }
        const text = (key: string): string => {
            const value = options[key];
            return ['string', 'number', 'boolean'].includes(typeof value) ? (value === true ? '1' : value === false ? '' : String(value)).trim() : '';
        };

        switch (String(data.name ?? '')) {
            case 'help':
                return DiscordInteractions.reply(ChatCommands.help());
            case 'link':
                return DiscordInteractions.reply(await this.link(workspace, text('code'), personId, person));
            case 'status':
                return DiscordInteractions.reply(sees ? await this.commands.status(workspace) : DiscordInteractions.stranger());
            case 'machine':
                return DiscordInteractions.reply(sees ? await this.commands.machine(workspace, text('name')) : DiscordInteractions.stranger());
            case 'checknow':
                return sees ? this.checkNow(workspace, user, text('monitor'), token) : DiscordInteractions.reply(DiscordInteractions.stranger());
            case 'mute':
                return DiscordInteractions.reply(sees ? await this.mute(workspace, user, text('monitor'), Math.trunc(Number(options.minutes ?? 60)) || 0) : DiscordInteractions.stranger());
            default:
                return DiscordInteractions.reply('ServerOS doesn’t know that command.');
        }
    }

    private async button(workspace: Workspace, data: Record<string, unknown>, user: User | null, token: string): Promise<Record<string, unknown>> {
        const m = /^serveros:(check|restart|mute):(\d{1,18})$/.exec(String(data.custom_id ?? ''));
        if (m === null) return DiscordInteractions.reply('That button doesn’t work any more. Open ServerOS instead.');
        const post = await ChatPost.query().whereKey(Number(m[2])).where('workspace_id', workspace.id).where('chat', DiscordInteractions.CHAT).first();
        if (post === null) return DiscordInteractions.reply('That button doesn’t work any more. Open ServerOS instead.');
        if (user === null || !(await ChatCommands.allowed(workspace, user))) return DiscordInteractions.reply(ChatCommands.refusal(workspace, user));

        const name = user.name;
        const reply = await this.commands.press(chatActionFrom(m[1]), post, user, DiscordInteractions.CHAT, (result: string) => this.followUp(token, `${name}: ${result}`));

        return DiscordInteractions.reply(`${name}: ${reply}`, true);
    }

    private async checkNow(workspace: Workspace, user: User | null, reference: string, token: string): Promise<Record<string, unknown>> {
        const monitor = await this.commands.findMonitor(workspace, reference);
        if (typeof monitor === 'string') return DiscordInteractions.reply(monitor);

        return DiscordInteractions.reply(await this.commands.checkNow(workspace, user, monitor, (result: string) => this.followUp(token, result)));
    }

    private async mute(workspace: Workspace, user: User | null, reference: string, minutes: number): Promise<string> {
        const monitor = await this.commands.findMonitor(workspace, reference);
        return typeof monitor === 'string' ? monitor : this.commands.mute(workspace, user, monitor, minutes, DiscordInteractions.CHAT);
    }

    private async link(workspace: Workspace, code: string, personId: string, person: Record<string, unknown>): Promise<string> {
        const name = typeof person.global_name === 'string' ? person.global_name : typeof person.username === 'string' ? person.username : null;
        const user = personId === '' || code === '' ? null : await ChatLinks.redeem(DiscordInteractions.CHAT, workspace, code, personId, name);

        return user === null
            ? 'That code didn’t work. Make a new one in your ServerOS profile, under Chat accounts. Codes work once, for ' + ChatLinks.MINUTES + ' minutes.'
            : `Linked to ${user.name} in ${workspace.name}. The buttons on alerts now work for you, as far as your role allows.`;
    }

    private async followUp(token: string, text: string): Promise<void> {
        if (token === '') return;
        try {
            await new DiscordClient().editReply(token, { content: mbSubstr(DiscordChat.escape(text), 0, 2000), allowed_mentions: { parse: [] } });
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            Log.warning('Discord reply failed', { error: e.message });
        }
    }

    private static stranger(): string {
        return 'Link your account first with /link and the code from your ServerOS profile, or ask in the alerts channel.';
    }

    private static reply(text: string, isPublic = false): Record<string, unknown> {
        const data: Record<string, unknown> = { content: mbSubstr(DiscordChat.escape(text), 0, 2000) };
        if (!isPublic) data.flags = EPHEMERAL;
        data.allowed_mentions = { parse: [] };
        return { type: REPLY, data };
    }
}
