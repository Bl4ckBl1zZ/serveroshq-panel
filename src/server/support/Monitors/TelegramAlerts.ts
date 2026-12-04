/**
 * App\Support\Monitors\TelegramAlerts: alerts posted to a Telegram chat by the
 * workspace's own bot (made with @BotFather). The bot's token is a password: it's kept
 * encrypted, goes only to api.telegram.org, and is never logged or shown again.
 */
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import type { Workspace } from '@/server/models/Workspace';
import { ChatFailed } from '../Integrations/Chat/ChatFailed';
import { filled, mbSubstr } from '../Integrations/php';
import { TelegramApi } from '../Integrations/Telegram/TelegramApi';

export class TelegramAlerts {
    /** A chat's number (groups and channels are negative, like -1001234567890), or a public channel's @name. */
    static readonly CHAT_PATTERN = '/^(?:-?\\d{1,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/';

    /** What @BotFather hands out: the bot's number, a colon, then the secret. */
    static readonly TOKEN_PATTERN = '/^\\d{3,20}:[A-Za-z0-9_-]{30,80}$/';

    static readonly MAX_TEXT = 4000;

    static configured(workspace: Workspace): boolean {
        return filled(workspace.alert_telegram_chat) && filled(workspace.alert_telegram_token);
    }

    static rules(chat = 'telegram_chat', token = 'telegram_token'): Record<string, string[]> {
        return {
            [chat]: ['nullable', 'string', 'max:64', 'regex:' + TelegramAlerts.CHAT_PATTERN],
            [token]: ['nullable', 'string', 'max:128', 'regex:' + TelegramAlerts.TOKEN_PATTERN],
        };
    }

    static messages(chat = 'telegram_chat', token = 'telegram_token'): Record<string, string> {
        return {
            [chat + '.regex']: 'A chat id is a number, like -1001234567890, or a public channel’s @name.',
            [token + '.regex']: 'That isn’t a bot token. @BotFather gives one like 123456789:AA…',
        };
    }

    /**
     * The chat and token to save from validated input. A chat left out keeps what's
     * saved, an empty one removes Telegram, and a token left out or empty keeps the
     * saved one (it's never shown, so it can't be sent back).
     *
     * @throws ValidationException
     */
    static merge(workspace: Workspace, data: Record<string, unknown>, chatKey = 'telegram_chat', tokenKey = 'telegram_token'): { chat: string | null; token: string | null } {
        const given = (key: string): string | null => {
            const value = data[key];
            return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
        };

        const chat = chatKey in data ? given(chatKey) : workspace.alert_telegram_chat;
        if (chat === null) return { chat: null, token: null };

        const token = given(tokenKey) ?? workspace.alert_telegram_token;
        if (!filled(token)) {
            throw ValidationException.withMessages({ [tokenKey]: 'Add the bot’s token from @BotFather too.' });
        }

        return { chat, token: token as string };
    }

    async test(workspace: Workspace, token: string, chat: string): Promise<string | null> {
        return this.send(token, chat, `Test from ServerOS: alerts for ${workspace.name} will arrive here.`);
    }

    /** What went wrong, in words a person can act on; null when it was sent. */
    async send(token: string, chat: string, text: string): Promise<string | null> {
        try {
            await TelegramApi.make().call(token, 'sendMessage', {
                chat_id: chat,
                text: mbSubstr(text, 0, TelegramAlerts.MAX_TEXT),
                disable_web_page_preview: true,
            });
        } catch (e) {
            if (e instanceof ChatFailed) return e.message;
            throw e;
        }

        return null;
    }
}
