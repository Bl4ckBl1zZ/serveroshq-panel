/**
 * App\Support\Monitors\MonitorAlerts: tells people a monitor went down, came back or has
 * a certificate running out: email to owners and admins, the workspace's webhook, its
 * chats (ChatTargets) and its incident tools (IncidentRouter).
 *
 *   await MonitorAlerts.make().down(monitor, incident);
 *   MonitorAlerts.duration(3700) // '1 h 1 min'
 */
import { CURLOPT_RESOLVE, Http, type Response } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Log, rescue } from '@/server/log';
import type { Monitor } from '@/server/models/Monitor';
import type { MonitorIncident } from '@/server/models/MonitorIncident';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MonitorAlert } from '@/server/notifications/MonitorAlert';
import { Notification } from '@/server/notifications/NotificationManager';
import { ChatAlert } from '../Integrations/Chat/ChatAlert';
import { ChatTargets } from '../Integrations/Chat/ChatTargets';
import { parseUrl } from '../Integrations/php';
import { AlertKinds } from './AlertKinds';
import { type HostResolver, hostResolver } from './HostResolver';
import { MonitorProbe } from './MonitorProbe';
import { MonitorService } from './MonitorService';

export class MonitorAlerts {
    static readonly KEY = 'App\\Support\\Monitors\\MonitorAlerts';

    constructor(
        private readonly resolver: HostResolver = hostResolver(),
        private readonly chats: ChatTargets = ChatTargets.make(),
    ) {}

    static make(): MonitorAlerts {
        return app.make<MonitorAlerts>(MonitorAlerts.KEY, () => new MonitorAlerts());
    }

    async down(monitor: Monitor, incident: MonitorIncident): Promise<void> {
        await this.send(monitor, 'monitor.down', `${monitor.name} is down`, [monitor.target(), incident.cause], true);
        const { IncidentRouter } = await import('../Integrations/Incidents/IncidentRouter');
        await IncidentRouter.make().monitorDown(monitor, incident);
    }

    async recovered(monitor: Monitor, incident: MonitorIncident | null): Promise<void> {
        const after = incident !== null ? 'Back after ' + MonitorAlerts.duration(Math.trunc(incident.started_at.diffInSeconds(incident.resolved_at ?? now()))) + ' down.' : 'Back up.';

        await this.send(monitor, 'monitor.up', `${monitor.name} is back up`, [monitor.target(), after], false);
        const { IncidentRouter } = await import('../Integrations/Incidents/IncidentRouter');
        await IncidentRouter.make().monitorUp(monitor, incident);
    }

    async certificateExpiring(monitor: Monitor): Promise<void> {
        const days = Math.max(0, Math.floor(now().diffInDays(monitor.ssl_expires_at, false)));

        await this.send(
            monitor,
            'certificate.expiring',
            `${monitor.name}’s certificate expires in ${days} ` + (days === 1 ? 'day' : 'days'),
            [monitor.target(), 'It expires on ' + (monitor.ssl_expires_at?.format('D, M j, Y') ?? '') + '. Renew it before then, or visitors get a security warning.'],
            true,
        );
    }

    async test(workspace: Workspace, url: string): Promise<string | null> {
        return this.post(url, {
            event: 'test',
            text: `Test from ServerOS: alerts for ${workspace.name} will arrive here.`,
            content: `Test from ServerOS: alerts for ${workspace.name} will arrive here.`,
        });
    }

    private async send(monitor: Monitor, event: string, subject: string, lines: string[], bad: boolean): Promise<void> {
        const workspace = await monitor.related<Workspace>('workspace');
        const summary = { id: monitor.id, name: monitor.name, target: monitor.target(), status: monitor.status };
        if (!monitor.alerts || (await monitor.muted())) {
            if (monitor.alerts && !bad) {
                await this.resolvedQuietly(workspace, event, subject, lines, workspace.url('/monitors/' + monitor.id), 'Open the monitor', { monitor: summary });
            }
            return;
        }

        const service = bad ? await rescue(() => MonitorService.of(monitor), null, false) : null;
        await this.notify(workspace, event, subject, lines, workspace.url('/monitors/' + monitor.id), bad, 'Open the monitor', {
            monitor: summary,
            ...(service !== null && service.managed
                ? {
                      machine: { id: service.machine, name: service.machineName },
                      service: { key: service.key, name: service.name },
                  }
                : {}),
        });
    }

    async notify(workspace: Workspace, event: string, subject: string, lines: string[], url: string, bad: boolean, actionLabel: string, extra: Record<string, unknown> = {}): Promise<void> {
        if (!AlertKinds.allows(workspace, event)) return;

        if (workspace.alert_email ?? true) {
            const recipients = await this.recipients(workspace, bad);
            if (recipients.length > 0) {
                try {
                    await Notification.send(recipients, new MonitorAlert(subject, lines, url, bad, actionLabel, workspace.id));
                } catch (e) {
                    Log.warning('Alert email failed', { workspace: workspace.id, event, error: e instanceof Error ? e.message : String(e) });
                }
            }
        }

        await this.webhook(workspace, event, subject + ': ' + lines.join(' ') + ' ' + url, url, extra, new ChatAlert(workspace, event, subject, lines, url, bad, actionLabel, extra));
    }

    /** A problem fixed while its alerts are quiet (a muted monitor, a machine in maintenance): chats edit the alert still open. */
    async resolvedQuietly(workspace: Workspace, event: string, subject: string, lines: string[], url: string, actionLabel: string, extra: Record<string, unknown> = {}): Promise<void> {
        await this.chats.deliver(new ChatAlert(workspace, event, subject, lines, url, false, actionLabel, extra).quietly());
    }

    /** A deploy that finished, for the chats that post every deploy. Not an alert: muted kinds don't apply. */
    async deployNotice(workspace: Workspace, subject: string, lines: string[], url: string, failed: boolean, extra: Record<string, unknown> = {}): Promise<void> {
        await this.chats.deliver(new ChatAlert(workspace, ChatAlert.DEPLOY_NOTICE, subject, lines, url, failed, 'Open the deploy', extra));
    }

    /**
     * Post to the workspace's webhook, if it has one (Slack reads `text`, Discord
     * `content`), and to its chats. Failures are logged, never thrown.
     */
    async webhook(workspace: Workspace, event: string, text: string, url: string, extra: Record<string, unknown> = {}, alert: ChatAlert | null = null): Promise<void> {
        await this.chats.deliver(alert ?? ChatAlert.plain(workspace, event, text, url, extra));

        if (typeof workspace.alert_webhook_url !== 'string' || workspace.alert_webhook_url === '') return;

        const error = await this.post(workspace.alert_webhook_url, { event, text, content: text, url, ...extra });
        if (error !== null) {
            Log.warning('Alert webhook failed', { workspace: workspace.id, event, error });
        }
    }

    private async recipients(workspace: Workspace, bad = true): Promise<User[]> {
        const members = await workspace.members().withPivot('role', 'alert_emails').wherePivotIn('role', ['owner', 'admin']).get();
        const seen = new Set<number>();
        return members.filter((user) => {
            const pivot = user.getRelation('pivot') as { getAttribute(key: string): unknown } | null | undefined;
            const emails = pivot?.getAttribute('alert_emails') ?? 'all';
            const wanted = emails === 'none' ? false : emails === 'problems' ? bad : true;
            if (!wanted || seen.has(user.id)) return false;
            seen.add(user.id);
            return true;
        });
    }

    private async post(url: string, body: Record<string, unknown>): Promise<string | null> {
        const parts = parseUrl(url);
        const host = parts?.host;
        if (!url.toLowerCase().startsWith('https://') || typeof host !== 'string') return 'The webhook needs an https:// address.';
        const addresses = await this.resolver.resolve(host);
        if (addresses.length === 0) return 'That address can’t be reached from the panel.';
        const ip = addresses[0].includes(':') ? `[${addresses[0]}]` : addresses[0];
        const port = parts?.port ?? 443;

        let response: Response;
        try {
            response = await Http.timeout(8)
                .withOptions({ allow_redirects: false, curl: { [CURLOPT_RESOLVE]: [`${host}:${port}:${ip}`] } })
                .withHeaders({ 'User-Agent': MonitorProbe.USER_AGENT })
                .post(url, body);
        } catch {
            return 'Couldn’t reach the webhook.';
        }

        return response.successful() ? null : `The webhook answered ${response.status()}.`;
    }

    static duration(seconds: number): string {
        if (seconds < 60) return `${seconds} s`;
        if (seconds < 3600) return `${Math.trunc(seconds / 60)} min`;
        if (seconds < 86400) return `${Math.trunc(seconds / 3600)} h ${Math.trunc((seconds % 3600) / 60)} min`;
        return `${Math.trunc(seconds / 86400)} d ${Math.trunc((seconds % 86400) / 3600)} h`;
    }
}
