/**
 * App\Support\Integrations\Telegram\TelegramChat: alerts in the workspace's Telegram
 * chat, as the one line they've always been, with buttons under them once the bot
 * answers (Check now, Restart, Mute 1 hour, then Open). The alert that says it's fixed
 * edits the message.
 */
import { app } from '@/server/laravel/container';
import type { ChatPost } from '@/server/models/ChatPost';
import { TelegramAlerts } from '../../Monitors/TelegramAlerts';
import type { ChatAction } from '../Chat/ChatAction';
import type { ChatAlert } from '../Chat/ChatAlert';
import { ChatFailed } from '../Chat/ChatFailed';
import { type ChatDestination, ThreadedChat } from '../Chat/ThreadedChat';
import { mbSubstr } from '../php';
import { TelegramApi } from './TelegramApi';
import { TelegramWebhooks } from './TelegramWebhooks';

export class TelegramChat extends ThreadedChat {
    static readonly KEY = 'App\\Support\\Integrations\\Telegram\\TelegramChat';

    constructor(private readonly api: TelegramApi = TelegramApi.make()) {
        super();
    }

    static make(): TelegramChat {
        return app.make<TelegramChat>(TelegramChat.KEY, () => new TelegramChat());
    }

    chat(): string {
        return 'telegram';
    }

    protected async destinations(alert: ChatAlert): Promise<ChatDestination[]> {
        if (alert.isDeployNotice() || !TelegramAlerts.configured(alert.workspace)) return [];
        return [{ destination: String(alert.workspace.alert_telegram_chat), integration: null }];
    }

    protected async post(alert: ChatAlert, post: ChatPost): Promise<string> {
        const token = String(alert.workspace.alert_telegram_token);
        const actions = (await TelegramWebhooks.answering(alert.workspace)) !== null ? alert.actions() : [];
        const body = {
            chat_id: post.destination,
            text: mbSubstr(alert.text(), 0, TelegramAlerts.MAX_TEXT),
            disable_web_page_preview: true,
        };

        let sent: unknown;
        try {
            sent = await this.api.call(token, 'sendMessage', { ...body, reply_markup: TelegramChat.keyboard(alert, post, actions) });
        } catch (e) {
            // A link Telegram won't take on a button (a panel on a private address) shouldn't stop the alert.
            if (!(e instanceof ChatFailed) || e.message !== 'Telegram didn’t accept the link on a button.') throw e;
            sent = await this.api.call(token, 'sendMessage', { ...body, reply_markup: TelegramChat.keyboard(alert, post, actions, false) });
        }

        return sent !== null && typeof sent === 'object' && !Array.isArray(sent) ? String((sent as Record<string, unknown>).message_id ?? '') : '';
    }

    protected async resolve(recovery: ChatAlert, open: ChatPost): Promise<boolean> {
        try {
            await this.api.call(String(recovery.workspace.alert_telegram_token), 'editMessageText', {
                chat_id: open.destination,
                message_id: Math.trunc(Number(open.message_id)) || 0,
                text: mbSubstr(recovery.text() + `\n\nEarlier: ${open.subject}.`, 0, TelegramAlerts.MAX_TEXT),
                disable_web_page_preview: true,
                reply_markup: TelegramChat.keyboard(recovery, open, []),
            });
        } catch (e) {
            if (!(e instanceof ChatFailed)) throw e;
            return e.message === 'not modified';
        }

        return true;
    }

    private static keyboard(alert: ChatAlert, post: ChatPost, actions: ChatAction[], link = true): { inline_keyboard: Record<string, string>[][] } {
        const rows: Record<string, string>[][] = [];
        const buttons = actions.map((action) => ({ text: alert.label(action), callback_data: `${action}:${post.id}` }));
        if (buttons.length > 0) rows.push(buttons);
        if (link) rows.push([{ text: alert.actionLabel, url: alert.url }]);

        return { inline_keyboard: rows };
    }
}
