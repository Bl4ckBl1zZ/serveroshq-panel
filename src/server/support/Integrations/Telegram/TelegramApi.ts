/**
 * App\Support\Integrations\Telegram\TelegramApi: the Telegram Bot API
 * (https://core.telegram.org/bots/api), with the workspace's own bot token. The token
 * is in the address, so nothing that holds the address (an exception's message) is
 * ever passed on.
 *
 *   await app.make<TelegramApi>(TelegramApi.KEY, () => new TelegramApi()).call(token, 'sendMessage', { chat_id, text });
 */
import { Http, type Response } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { ChatFailed } from '../Chat/ChatFailed';

export class TelegramApi {
    static readonly KEY = 'App\\Support\\Integrations\\Telegram\\TelegramApi';

    static readonly BASE = 'https://api.telegram.org/bot';

    static make(): TelegramApi {
        return app.make<TelegramApi>(TelegramApi.KEY, () => new TelegramApi());
    }

    /**
     * Telegram's result: a map, a bool, or null.
     *
     * @throws ChatFailed
     */
    async call(token: string, method: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown> | unknown[] | boolean | null> {
        let response: Response;
        try {
            // An empty body goes as {} (PHP's (object) []), like Telegram expects.
            response = await Http.timeout(8).withOptions({ allow_redirects: false }).asJson().post(TelegramApi.BASE + token + '/' + method, body);
        } catch {
            // The exception's message can hold the address, and with it the token.
            throw new ChatFailed('Couldn’t reach Telegram.');
        }

        if (response.successful()) {
            const result = response.json('result');
            return (result !== null && typeof result === 'object') || typeof result === 'boolean' ? result : null;
        }

        throw new ChatFailed(TelegramApi.explain(response));
    }

    /** What went wrong, in words a person can act on. */
    static explain(response: Response): string {
        const description = response.json('description');
        const said = (typeof description === 'string' ? description : description === null || description === undefined ? '' : String(description)).toLowerCase();
        const status = response.status();
        if (status === 401 || status === 404) return 'Telegram didn’t accept the bot token.';
        if (said.includes('chat not found')) return 'Telegram couldn’t find that chat. Add the bot to the group or channel first, or send the bot a message.';
        if (said.includes('message is not modified')) return 'not modified';
        if (said.includes('message to edit not found') || said.includes("message can't be edited")) return 'That message can’t be edited any more.';
        if (said.includes('button_url_invalid') || said.includes('wrong http url')) return 'Telegram didn’t accept the link on a button.';
        if (said.includes('https url must be provided') || said.includes('bad webhook')) return 'Telegram can’t send updates to this panel’s address. It needs a public https address.';
        if (status === 403) return 'The bot can’t post in that chat. Add it to the group or channel, or start a chat with it.';
        if (status === 429) return 'Telegram is asking to slow down. Try again in a minute.';
        return `Telegram answered ${status}.`;
    }
}
