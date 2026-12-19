/** App\Mcp\Tools\Monitor\UpdateAlertSettings (update_alert_settings). */
import { parseUrlHost } from '@/server/laravel/php';
import { Rule } from '@/server/laravel/validation';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { TelegramWebhooks } from '@/server/support/Integrations/Telegram/TelegramWebhooks';
import { AlertKinds } from '@/server/support/Monitors/AlertKinds';
import { hostResolver } from '@/server/support/Monitors/HostResolver';
import { TelegramAlerts } from '@/server/support/Monitors/TelegramAlerts';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { AlertSettings } from './AlertSettings';
import { Monitors } from './Monitors';

const truthy = (value: unknown) => value === true || value === 1 || value === '1' || value === 'true';

export class UpdateAlertSettings extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Monitor\\UpdateAlertSettings';

    name(): string {
        return 'update_alert_settings';
    }

    title(): string {
        return 'Change where alerts go';
    }

    description(): string {
        return (
            'Changes where the workspace’s alerts go (monitors down and back, machines that stop reporting, full disks, expiring certificates). email turns alert emails to owners and admins on or off. webhook sets the https address alerts are posted to (a Slack or Discord incoming webhook works as is); an empty string removes it. telegram_chat and telegram_token send alerts to a Telegram chat through the person’s own bot (made with @BotFather, and added to the group or channel): the chat id is a number like -1001234567890 or a public channel’s @name; the token is kept encrypted and never returned, and left out it keeps the saved one; an empty telegram_chat removes Telegram. off lists the kinds of alert not to send at all (machines, resources, services, deploys, backups, monitors, workflows, updates, security); an empty list sends every kind. Give only what changes: what’s set stays when it’s left out. ' +
            'The webhook must be reachable from the internet. Try it first with send_test_alert. Returns the settings (the webhook’s address and the bot’s token aren’t echoed back).'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            email: Schema.boolean('Email alerts to the workspace’s owners and admins.'),
            webhook: Schema.string('The https address to post alerts to, like a Slack incoming webhook. An empty string removes it.', null, 2000),
            telegram_chat: Schema.string('The Telegram chat to post alerts to: its id, like -1001234567890, or a public channel’s @name. An empty string removes Telegram.', null, 64),
            telegram_token: Schema.string('The Telegram bot’s token from @BotFather, like 123456789:AA… Left out, the saved one stays.', null, 128),
            off: Schema.array(
                Schema.string('A kind of alert.', AlertKinds.keys()),
                'The kinds of alert not to send, by email or webhook: machines (stopped reporting), resources (high CPU, memory or disk usage), services (stopped or crash-looping), deploys, backups, monitors (down, certificates expiring), workflows (failed runs), updates (a daemon update waiting for approval, and installed, on machines whose policy asks first), security (known vulnerabilities, CVEs, that a waiting OS update fixes). The whole list: an empty list turns every kind on.',
                AlertKinds.keys().length,
            ),
        });
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return true;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const has = (key: string) => Object.prototype.hasOwnProperty.call(args, key);
        if (!['email', 'webhook', 'telegram_chat', 'telegram_token', 'off'].some(has)) {
            throw new ToolError('Nothing to change: give email, webhook, telegram_chat, telegram_token or off.');
        }
        await Monitors.throttle(context, 'alerts', 20, 'That’s a lot of changes to alerts in a minute.');

        const workspace = context.workspace;
        const data = await this.validate(
            { email: Boolean(workspace.alert_email ?? true), ...args },
            {
                email: ['required', 'boolean'],
                webhook: ['nullable', 'string', 'max:2000', 'url:https'],
                ...TelegramAlerts.rules(),
                off: ['sometimes', 'array'],
                'off.*': ['string', Rule.in(AlertKinds.keys())],
            } as never,
            { 'webhook.url': 'The webhook needs an https:// address.', 'off.*.in': 'Kinds are: ' + AlertKinds.keys().join(', ') + '.', ...TelegramAlerts.messages() },
        );

        let webhook = workspace.alert_webhook_url ?? null;
        if (has('webhook')) {
            webhook = typeof data.webhook === 'string' && data.webhook.trim() !== '' ? data.webhook.trim() : null;
            if (webhook !== null && (await hostResolver().resolve(String(parseUrlHost(webhook) ?? ''))).length === 0) {
                throw new ToolError('That address can’t be reached from the panel.');
            }
        }

        let telegram: { chat: string | null; token: string | null };
        try {
            telegram = TelegramAlerts.merge(workspace, data);
        } catch (e) {
            if (e instanceof ValidationException) throw new ToolError(Object.values(e.errors).flat().join(' '));
            throw e;
        }

        const off = 'off' in data ? (Array.isArray(data.off) ? data.off : Object.values((data.off ?? {}) as Record<string, unknown>)).map(String) : null;
        const muted = off !== null ? AlertKinds.keys().filter((key) => off.includes(key)) : AlertKinds.muted(workspace);

        const email = truthy(data.email);
        const previousToken = workspace.alert_telegram_token ?? null;
        await workspace
            .forceFill({
                alert_email: email,
                alert_webhook_url: webhook,
                alert_telegram_chat: telegram.chat,
                alert_telegram_token: telegram.token,
                alert_muted: muted,
            })
            .save();
        await context.record('alerts.update', null, null, { email, webhook: webhook !== null, telegram: telegram.chat !== null, muted });
        await TelegramWebhooks.make().sync(workspace, previousToken);

        return { ...(await AlertSettings.present(context)), note: 'Saved.' };
    }
}
