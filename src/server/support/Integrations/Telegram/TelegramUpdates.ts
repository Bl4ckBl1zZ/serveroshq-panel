/**
 * App\Support\Integrations\Telegram\TelegramUpdates: what the bot does with an update
 * Telegram sent (already checked against the webhook's secret): commands in a message,
 * and alert buttons pressed (callback_query). Reading works for anyone in the alert chat
 * and for linked members; buttons and commands that change something need a linked
 * member whose role can manage machines.
 */
import { app } from '@/server/laravel/container';
import { Log } from '@/server/log';
import { ChatPost } from '@/server/models/ChatPost';
import type { TelegramBot } from '@/server/models/TelegramBot';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { TelegramAlerts } from '../../Monitors/TelegramAlerts';
import { chatActionFrom, type ChatAction } from '../Chat/ChatAction';
import { ChatCommands } from '../Chat/ChatCommands';
import { ChatFailed } from '../Chat/ChatFailed';
import { ChatLinks } from '../Chat/ChatLinks';
import { asRecord, isInt, mbStrimwidth, mbSubstr, sameIgnoringCase } from '../php';
import { TelegramApi } from './TelegramApi';

export class TelegramUpdates {
    static readonly KEY = 'App\\Support\\Integrations\\Telegram\\TelegramUpdates';

    static readonly CHAT = 'telegram';

    constructor(
        private readonly api: TelegramApi = TelegramApi.make(),
        private readonly commands: ChatCommands = ChatCommands.make(),
    ) {}

    static make(): TelegramUpdates {
        return app.make<TelegramUpdates>(TelegramUpdates.KEY, () => new TelegramUpdates());
    }

    async handle(bot: TelegramBot, update: Record<string, unknown>): Promise<void> {
        const workspace = await bot.related<Workspace>('workspace');
        if (!TelegramAlerts.configured(workspace)) return;

        if (update.callback_query !== null && typeof update.callback_query === 'object') {
            await this.button(bot, workspace, asRecord(update.callback_query));
        } else if (update.message !== null && typeof update.message === 'object') {
            await this.message(bot, workspace, asRecord(update.message));
        }
    }

    private async message(bot: TelegramBot, workspace: Workspace, message: Record<string, unknown>): Promise<void> {
        const text = String(message.text ?? '').trim();
        const m = /^\/([a-z_]{1,32})(?:@([A-Za-z0-9_]{1,64}))?(?:\s+([\s\S]*))?$/.exec(text);
        if (m === null) return;
        const command = m[1].toLowerCase();
        const to = m[2] ?? '';
        const args = (m[3] ?? '').trim();
        if (to !== '' && bot.username !== null && !sameIgnoringCase(to, bot.username)) return;

        const chat = asRecord(message.chat);
        const chatId = String(chat.id ?? '');
        const from = asRecord(message.from);
        const fromId = String(from.id ?? '');
        if (chatId === '' || fromId === '') return;
        const isPrivate = (chat.type ?? null) === 'private';
        const alertChat = TelegramUpdates.isAlertChat(workspace, chat);
        const user = await ChatLinks.member(workspace, TelegramUpdates.CHAT, fromId);
        const sees = alertChat || user !== null;
        const replyTo = isInt(message.message_id) ? message.message_id : null;
        const send = (reply: string) => this.send(workspace, chatId, reply, replyTo);

        let reply: string | null;
        switch (command) {
            case 'start':
                reply = args !== '' ? await this.link(workspace, args, from) : isPrivate ? ChatCommands.help() : null;
                break;
            case 'link':
                reply = await this.link(workspace, args, from);
                break;
            case 'help':
                reply = ChatCommands.help();
                break;
            case 'status':
                reply = sees ? await this.commands.status(workspace) : TelegramUpdates.stranger();
                break;
            case 'machine':
                reply = sees ? await this.commands.machine(workspace, args) : TelegramUpdates.stranger();
                break;
            case 'checknow':
                reply = sees ? await this.checkNow(workspace, user, args, send) : TelegramUpdates.stranger();
                break;
            case 'mute':
                reply = sees ? await this.mute(workspace, user, args) : TelegramUpdates.stranger();
                break;
            default:
                reply = isPrivate ? ChatCommands.help() : null;
        }

        if (reply !== null) await send(reply);
    }

    private async button(_bot: TelegramBot, workspace: Workspace, query: Record<string, unknown>): Promise<void> {
        const id = String(query.id ?? '');
        const fromId = String(asRecord(query.from).id ?? '');
        if (id === '' || fromId === '') return;
        let post: ChatPost | null = null;
        let action: ChatAction | null = null;
        const m = /^(check|restart|mute):(\d{1,18})$/.exec(String(query.data ?? ''));
        if (m !== null) {
            action = chatActionFrom(m[1]);
            post = await ChatPost.query().whereKey(Number(m[2])).where('workspace_id', workspace.id).where('chat', TelegramUpdates.CHAT).first();
        }
        if (post === null || action === null) {
            await this.answer(workspace, id, 'That button doesn’t work any more. Open ServerOS instead.', true);
            return;
        }

        const user = await ChatLinks.member(workspace, TelegramUpdates.CHAT, fromId);
        if (user === null || !(await ChatCommands.allowed(workspace, user))) {
            await this.answer(workspace, id, ChatCommands.refusal(workspace, user), true);
            return;
        }

        const message = asRecord(query.message);
        const replyTo = isInt(message.message_id) ? message.message_id : null;
        const chatId = String(asRecord(message.chat).id ?? post.destination);
        const name = user.name;
        const reply = await this.commands.press(action, post, user, TelegramUpdates.CHAT, (result: string) => this.send(workspace, chatId, `${name}: ${result}`, replyTo));
        await this.answer(workspace, id, reply, false);
        await this.send(workspace, chatId, `${name}: ${reply}`, replyTo);
    }

    private async link(workspace: Workspace, code: string, from: Record<string, unknown>): Promise<string> {
        const name = (String(from.first_name ?? '') + ' ' + String(from.last_name ?? '')).trim();
        const handle = typeof from.username === 'string' ? '@' + from.username : null;
        const user = code === '' ? null : await ChatLinks.redeem(TelegramUpdates.CHAT, workspace, code, String(from.id ?? ''), handle ?? (name !== '' ? name : null));

        return user === null
            ? 'That code didn’t work. Make a new one in your ServerOS profile, under Chat accounts. Codes work once, for ' + ChatLinks.MINUTES + ' minutes.'
            : `Linked to ${user.name} in ${workspace.name}. The buttons on alerts now work for you, as far as your role allows.`;
    }

    private async checkNow(workspace: Workspace, user: User | null, args: string, send: (text: string) => Promise<void>): Promise<string> {
        const monitor = await this.commands.findMonitor(workspace, args);
        if (typeof monitor === 'string') return monitor;

        return this.commands.checkNow(workspace, user, monitor, (result: string) => send(result));
    }

    private async mute(workspace: Workspace, user: User | null, args: string): Promise<string> {
        const words = args.split(/\s+/);
        const last = words.length > 1 ? words[words.length - 1] : '';
        const minutes = last !== '' ? ChatCommands.minutes(last) : null;
        const name = minutes !== null ? words.slice(0, -1).join(' ').trim() : args;
        const monitor = await this.commands.findMonitor(workspace, name);

        return typeof monitor === 'string' ? monitor : this.commands.mute(workspace, user, monitor, minutes ?? 60, TelegramUpdates.CHAT);
    }

    static isAlertChat(workspace: Workspace, chat: Record<string, unknown>): boolean {
        const saved = String(workspace.alert_telegram_chat ?? '');
        if (saved === '') return false;

        return saved.startsWith('@') ? typeof chat.username === 'string' && sameIgnoringCase('@' + chat.username, saved) : String(chat.id ?? '') === saved;
    }

    private static stranger(): string {
        return 'This chat doesn’t get alerts from ServerOS. Ask in the alerts chat, or link your account with /link and the code from your ServerOS profile.';
    }

    private async send(workspace: Workspace, chatId: string, text: string, replyTo: number | null = null): Promise<void> {
        const body: Record<string, unknown> = {
            chat_id: chatId,
            text: mbSubstr(text, 0, TelegramAlerts.MAX_TEXT),
            disable_web_page_preview: true,
        };
        if (replyTo !== null) body.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true };
        try {
            await this.api.call(String(workspace.alert_telegram_token ?? ''), 'sendMessage', body);
        } catch (e) {
            if (!(e instanceof ChatFailed)) throw e;
            Log.warning('Telegram reply failed', { workspace: workspace.id, error: e.message });
        }
    }

    private async answer(workspace: Workspace, id: string, text: string, alert: boolean): Promise<void> {
        try {
            await this.api.call(String(workspace.alert_telegram_token ?? ''), 'answerCallbackQuery', {
                callback_query_id: id,
                text: mbStrimwidth(text, 0, 200, '…'),
                show_alert: alert,
            });
        } catch (e) {
            if (!(e instanceof ChatFailed)) throw e;
            Log.warning('Telegram reply failed', { workspace: workspace.id, error: e.message });
        }
    }
}
