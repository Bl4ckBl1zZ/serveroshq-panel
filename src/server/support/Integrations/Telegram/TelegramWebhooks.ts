/**
 * App\Support\Integrations\Telegram\TelegramWebhooks: makes the workspace's bot answer.
 * When its token is saved, ServerOS sets the bot's webhook to this panel (setWebhook
 * with a secret_token Telegram sends back on every update) and lists its commands
 * (setMyCommands). When the token goes or changes, the old webhook is taken off.
 */
import { isIP } from 'node:net';
import { route } from '@/server/http/router';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { config } from '@/server/laravel/config';
import { appKeyRaw, hashHmac } from '@/server/laravel/hmac';
import { rtrim } from '@/server/laravel/php';
import { Str } from '@/server/laravel/str';
import { TelegramBot } from '@/server/models/TelegramBot';
import type { Workspace } from '@/server/models/Workspace';
import { TelegramAlerts } from '../../Monitors/TelegramAlerts';
import { ChatFailed } from '../Chat/ChatFailed';
import { mbSubstr, parseUrl } from '../php';
import { TelegramApi } from './TelegramApi';

const PRIVATE_TLDS = ['test', 'example', 'invalid', 'localhost', 'local', 'internal', 'lan', 'home', 'arpa'];

export class TelegramWebhooks {
    static readonly COMMANDS = [
        { command: 'status', description: 'Machines, services and monitors that are down' },
        { command: 'machine', description: 'How one machine is doing: /machine web-1' },
        { command: 'checknow', description: 'Check a monitor now: /checknow api' },
        { command: 'mute', description: 'Mute a monitor: /mute api 1h' },
        { command: 'link', description: 'Link your ServerOS account: /link CODE' },
        { command: 'help', description: 'What the bot can do' },
    ];

    static readonly KEY = 'App\\Support\\Integrations\\Telegram\\TelegramWebhooks';

    constructor(private readonly api: TelegramApi = TelegramApi.make()) {}

    /** app(TelegramWebhooks::class). */
    static make(): TelegramWebhooks {
        return app.make<TelegramWebhooks>(TelegramWebhooks.KEY, () => new TelegramWebhooks());
    }

    /** Whether Telegram could reach this panel at all: a public https address, and not turned off. */
    static reachable(): boolean {
        const url = String(config('app.url') ?? '');
        const host = (parseUrl(url)?.host ?? '').toLowerCase();
        const tld = host.includes('.') ? host.slice(host.lastIndexOf('.') + 1) : host;
        const on: unknown = config('services.telegram.webhooks', true);

        return Boolean(on) && on !== '0' && url.toLowerCase().startsWith('https://') && host !== '' && isIP(host) === 0 && !PRIVATE_TLDS.includes(tld);
    }

    static url(bot: TelegramBot): string {
        return rtrim(String(config('app.url') ?? ''), '/') + route('telegram.webhook', { hook: bot.hook }, false);
    }

    /** The keyed hash a bot's token is kept as (hash_hmac('sha256', token, app.key)). */
    static tokenHash(token: string): string {
        return hashHmac('sha256', token, appKeyRaw());
    }

    /** Brings the bot in line with the workspace's saved token. Calls Telegram only when something changed or the last try didn't work. */
    async sync(workspace: Workspace, previousToken: string | null = null): Promise<TelegramBot | null> {
        let bot = await TelegramBot.query().where('workspace_id', workspace.id).first();
        const token = TelegramAlerts.configured(workspace) ? String(workspace.alert_telegram_token) : null;
        const hash = token === null ? null : TelegramWebhooks.tokenHash(token);

        if (bot !== null && bot.answers() && previousToken !== null && previousToken !== token) {
            await this.quietly(previousToken, 'deleteWebhook');
        }
        if (token === null || hash === null) {
            await bot?.delete();
            return null;
        }
        if (bot !== null && bot.token_hash === hash && bot.answers()) return bot;

        bot ??= new TelegramBot({ workspace_id: workspace.id, hook: Str.uuid() });
        if (!bot.exists || bot.token_hash !== hash) {
            bot.forceFill({ secret: Str.random(48), token_hash: hash, username: null, last_update_id: null });
        }

        if (!TelegramWebhooks.reachable()) {
            await bot.forceFill({ state: TelegramBot.UNREACHABLE, error: 'Telegram can only send buttons and commands to a panel on a public https address.', registered_at: null }).save();
            return bot;
        }

        try {
            const me = await this.api.call(token, 'getMe');
            await this.api.call(token, 'setWebhook', {
                url: TelegramWebhooks.url(bot),
                secret_token: bot.secret,
                allowed_updates: ['message', 'callback_query'],
                drop_pending_updates: true,
            });
            await this.api.call(token, 'setMyCommands', { commands: TelegramWebhooks.COMMANDS });
            const username = me !== null && typeof me === 'object' && !Array.isArray(me) ? me.username : null;
            await bot
                .forceFill({
                    state: TelegramBot.ON,
                    error: null,
                    username: typeof username === 'string' ? mbSubstr(username, 0, 64) : null,
                    registered_at: now(),
                })
                .save();
        } catch (e) {
            if (!(e instanceof ChatFailed)) throw e;
            await bot.forceFill({ state: TelegramBot.FAILED, error: mbSubstr(e.message, 0, 300), registered_at: null }).save();
        }

        return bot;
    }

    /** The bot's state for the alert settings, never its token or secret. */
    static async props(workspace: Workspace): Promise<{ state: string; username: string | null; error: string | null } | null> {
        if (!TelegramAlerts.configured(workspace)) return null;
        const bot = await TelegramBot.query().where('workspace_id', workspace.id).first();

        return bot === null ? null : { state: bot.state, username: bot.username, error: bot.error };
    }

    static async answering(workspace: Workspace): Promise<TelegramBot | null> {
        const bot = await TelegramBot.query().where('workspace_id', workspace.id).first();

        return bot !== null && bot.answers() && TelegramAlerts.configured(workspace) ? bot : null;
    }

    private async quietly(token: string, method: string): Promise<void> {
        try {
            await this.api.call(token, method);
        } catch (e) {
            if (!(e instanceof ChatFailed)) throw e;
        }
    }
}
