/** App\Mcp\Tools\Monitor\AlertSettings: where the workspace's alerts go, as the alert tools return it. */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { parseUrlHost } from '@/server/laravel/php';
import { Monitor } from '@/server/models/Monitor';
import type { User } from '@/server/models/User';
import { AlertKinds } from '@/server/support/Monitors/AlertKinds';
import { TelegramAlerts } from '@/server/support/Monitors/TelegramAlerts';
import type { McpContext } from '../../McpContext';

export const AlertSettings = {
    phpClass: 'App\\Mcp\\Tools\\Monitor\\AlertSettings',

    EVENTS: 'Sent when a monitor goes down or a machine stops reporting, when they’re back, when a disk is 90% full, when memory stays over 92% for 10 minutes, when a service stops or keeps crashing, when a deploy or a backup starts failing and when it works again, and two weeks before a certificate expires.',

    async present(context: McpContext): Promise<Record<string, unknown>> {
        const workspace = context.workspace;
        const webhook = typeof workspace.alert_webhook_url === 'string' && workspace.alert_webhook_url !== '' ? workspace.alert_webhook_url : null;
        const manager = await context.can(WorkspacePermission.ManageMachines);
        const monitors = (await Monitor.query().where('workspace_id', workspace.id).with('machine').get()) as Monitor[];
        let muted = 0;
        for (const m of monitors) if (m.alerts && (await m.muted())) muted++;

        return {
            email: {
                on: Boolean(workspace.alert_email ?? true),
                to: 'The workspace’s owners and admins, each as they choose in their notification settings: every alert, only problems (not “it’s back”), or none.',
                recipients: manager ? await AlertSettings.recipients(context) : null,
            },
            webhook: {
                set: webhook !== null,
                host: webhook !== null && manager ? parseUrlHost(webhook) : null,
            },
            telegram: {
                set: TelegramAlerts.configured(workspace),
                chat: manager ? (workspace.alert_telegram_chat ?? null) : null,
            },
            events: AlertSettings.EVENTS,
            off: AlertKinds.muted(workspace),
            kinds: AlertKinds.keys(),
            monitors: {
                total: monitors.length,
                alertsOff: monitors.filter((m) => !m.alerts).length,
                muted,
            },
            canChange: manager,
            url: context.url('/monitors'),
        };
    },

    async recipients(context: McpContext): Promise<{ name: string; role: string; gets: string }[]> {
        const users = (await context.workspace.members().withPivot('role', 'alert_emails').wherePivotIn('role', ['owner', 'admin']).orderBy('name').get()) as User[];
        const seen = new Set<number>();
        const out: { name: string; role: string; gets: string }[] = [];
        for (const user of users) {
            if (seen.has(user.id)) continue;
            seen.add(user.id);
            const pivot = (user as unknown as { pivot: Record<string, unknown> }).pivot;
            const gets = pivot.alert_emails ?? 'all';
            out.push({ name: user.name, role: String(pivot.role), gets: gets === 'none' ? 'none' : gets === 'problems' ? 'problems' : 'all' });
        }

        return out;
    },
};
