/**
 * App\Support\Monitors\AlertKinds: the kinds of alert a workspace can mute, and the
 * alert settings a page shows.
 *
 *   AlertKinds.of('monitor.down')            // 'monitors'
 *   AlertKinds.allows(workspace, 'deploy.failed')
 */
import type { Workspace } from '@/server/models/Workspace';
import { filled } from '../Integrations/php';
import { TelegramWebhooks } from '../Integrations/Telegram/TelegramWebhooks';
import { TelegramAlerts } from './TelegramAlerts';

export class AlertKinds {
    static readonly EVENTS: Record<string, string[]> = {
        machines: ['machine.offline', 'machine.online'],
        resources: ['machine.disk', 'machine.memory', 'machine.memory_ok', 'machine.cpu', 'machine.cpu_ok'],
        services: ['service.down', 'service.up', 'service.crash_loop'],
        deploys: ['deploy.failed', 'deploy.recovered'],
        backups: ['backup.failed', 'backup.recovered'],
        monitors: ['monitor.down', 'monitor.up', 'certificate.expiring'],
        workflows: ['workflow.failed'],
        updates: ['daemon.update_waiting'],
        security: ['security.vulnerability'],
    };

    static keys(): string[] {
        return Object.keys(AlertKinds.EVENTS);
    }

    static of(event: string): string | null {
        for (const [kind, events] of Object.entries(AlertKinds.EVENTS)) {
            if (events.includes(event)) return kind;
        }
        return null;
    }

    static muted(workspace: Workspace): string[] {
        const muted = workspace.alert_muted;
        const list = muted !== null && typeof muted === 'object' ? Object.values(muted as unknown as Record<string, unknown>) : [];
        return AlertKinds.keys().filter((key) => list.some((value) => String(value) === key));
    }

    /**
     * The alert settings a page shows. The webhook's address only to people who may
     * change it; the Telegram bot's token never, only that it's set.
     */
    static async props(workspace: Workspace, manager: boolean): Promise<Record<string, unknown>> {
        return {
            email: Boolean(workspace.alert_email ?? true),
            webhook: manager ? workspace.alert_webhook_url : null,
            webhookSet: filled(workspace.alert_webhook_url),
            telegram: {
                chat: manager ? workspace.alert_telegram_chat : null,
                set: TelegramAlerts.configured(workspace),
            },
            telegramBot: manager ? await TelegramWebhooks.props(workspace) : null,
            muted: AlertKinds.muted(workspace),
        };
    }

    static allows(workspace: Workspace, event: string): boolean {
        const kind = AlertKinds.of(event);
        return kind === null || !AlertKinds.muted(workspace).includes(kind);
    }
}
