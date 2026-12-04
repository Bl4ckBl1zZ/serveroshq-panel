/** App\Mcp\Tools\Monitor\SendTestAlert (send_test_alert). */
import { parseUrlHost } from '@/server/laravel/php';
import { MonitorAlerts } from '@/server/support/Monitors/MonitorAlerts';
import { TelegramAlerts } from '@/server/support/Monitors/TelegramAlerts';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Monitors } from './Monitors';

const filled = (v: unknown) => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '');

export class SendTestAlert extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Monitor\\SendTestAlert';

    static override notAudited = 'Sends a test alert; nothing changes';

    name(): string {
        return 'send_test_alert';
    }

    title(): string {
        return 'Send a test alert';
    }

    description(): string {
        return 'Posts a test message (“Test from ServerOS: alerts for … will arrive here.”) to a webhook or a Telegram chat, to check alerts will arrive. channel webhook (the default) tries the webhook given, or the workspace’s saved one when left out. channel telegram tries telegram_chat and telegram_token, each falling back to the saved one when left out. It posts to the person’s real channel, so do it when they ask. Returns ok, or what went wrong (not https, can’t be reached from the panel, the status it answered, Telegram turning down the token or the chat). Nothing is saved: update_alert_settings does that.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            channel: Schema.string('Where to send it: webhook (the default) or telegram.', ['webhook', 'telegram']),
            webhook: Schema.string('The https address to try, like a Slack incoming webhook. Left out: the saved webhook.', null, 2000),
            telegram_chat: Schema.string('With channel telegram: the chat id to try, like -1001234567890 or @channelname. Left out: the saved one.', null, 64),
            telegram_token: Schema.string('With channel telegram: the bot token to try. Left out: the saved one.', null, 128),
        });
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return false;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const workspace = context.workspace;
        if ((args.channel ?? 'webhook') === 'telegram') return this.telegram(context, args);

        const saved = typeof workspace.alert_webhook_url === 'string' && workspace.alert_webhook_url !== '' ? workspace.alert_webhook_url : null;
        const given = args.webhook !== undefined && args.webhook !== null && !(typeof args.webhook === 'string' && args.webhook.trim() === '');
        if (!given && saved === null) {
            throw new ToolError('No webhook is set for this workspace. Pass webhook to try one, or set one with update_alert_settings.');
        }

        const url = given
            ? String((await this.validate(args, { webhook: ['required', 'string', 'max:2000', 'url:https'] }, { 'webhook.url': 'The webhook needs an https:// address.' })).webhook)
            : (saved as string);
        await Monitors.throttle(context, 'test-alert', 10, 'That’s a lot of test alerts in a minute.');

        const error = await MonitorAlerts.make().test(workspace, url.trim());

        return {
            ok: error === null,
            error,
            webhook: given ? 'given' : 'saved',
            host: parseUrlHost(url.trim()),
            note: error === null ? 'Sent. Ask the person to check the channel.' : 'It didn’t arrive: ' + error,
        };
    }

    private async telegram(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const workspace = context.workspace;
        const data = await this.validate(args, TelegramAlerts.rules(), TelegramAlerts.messages());
        const chat = filled(data.telegram_chat) ? String(data.telegram_chat).trim() : (workspace.alert_telegram_chat ?? null);
        const token = filled(data.telegram_token) ? String(data.telegram_token).trim() : (workspace.alert_telegram_token ?? null);
        if (!filled(chat) || !filled(token)) {
            throw new ToolError('No Telegram chat is set for this workspace. Pass telegram_chat and telegram_token to try one, or set them with update_alert_settings.');
        }
        await Monitors.throttle(context, 'test-alert', 10, 'That’s a lot of test alerts in a minute.');

        const error = await new TelegramAlerts().test(workspace, String(token), String(chat));

        return {
            ok: error === null,
            error,
            channel: 'telegram',
            chat,
            note: error === null ? 'Sent. Ask the person to check the Telegram chat.' : 'It didn’t arrive: ' + error,
        };
    }
}
