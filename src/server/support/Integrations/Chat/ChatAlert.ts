/**
 * App\Support\Integrations\Chat\ChatAlert: one alert on its way to the workspace's
 * chats, with what it's about. The thread ties a problem to the alert that says it's
 * fixed (monitor:12 down, then up), so a chat can edit the first message.
 */
import type { Workspace } from '@/server/models/Workspace';
import { asRecord, isInt, mbStrimwidth } from '../php';
import { ChatAction } from './ChatAction';

/** What each problem's thread is called, by the event that opens it. */
const OPENS: Record<string, string> = {
    'monitor.down': 'monitor',
    'machine.offline': 'machine',
    'machine.cpu': 'cpu',
    'machine.memory': 'memory',
    'service.down': 'service',
    'service.crash_loop': 'service',
    'deploy.failed': 'deploy',
    'backup.failed': 'backup',
};

/** The event that says each thread is fixed. */
const RESOLVES: Record<string, string> = {
    'monitor.up': 'monitor',
    'machine.online': 'machine',
    'machine.cpu_ok': 'cpu',
    'machine.memory_ok': 'memory',
    'service.up': 'service',
    'deploy.recovered': 'deploy',
    'backup.recovered': 'backup',
};

export class ChatAlert {
    static readonly DEPLOY_NOTICE = 'deploy.finished';

    constructor(
        readonly workspace: Workspace,
        readonly event: string,
        readonly subject: string,
        readonly lines: string[],
        readonly url: string,
        readonly bad: boolean,
        readonly actionLabel: string,
        /** what the alert is about (monitor, machine, service, job_id), as MonitorAlerts.notify gets it */
        readonly extra: Record<string, unknown> = {},
        private readonly plainText: string | null = null,
        readonly editOnly = false,
    ) {}

    /** The alert that a problem is fixed, for chats only, while its alerts are muted. */
    quietly(): ChatAlert {
        return new ChatAlert(this.workspace, this.event, this.subject, this.lines, this.url, this.bad, this.actionLabel, this.extra, this.plainText, true);
    }

    /** An alert that arrives as one line of text (VulnerabilityAlerts). */
    static plain(workspace: Workspace, event: string, text: string, url: string, extra: Record<string, unknown> = {}): ChatAlert {
        return new ChatAlert(workspace, event, text, [], url, true, 'Open it', extra, text);
    }

    /** The alert as one line, the way the webhook and Telegram have always had it. */
    text(): string {
        return this.plainText ?? this.subject + ': ' + this.lines.join(' ') + ' ' + this.url;
    }

    isDeployNotice(): boolean {
        return this.event === ChatAlert.DEPLOY_NOTICE;
    }

    isDeploy(): boolean {
        return this.event.startsWith('deploy.');
    }

    opens(): boolean {
        return this.event in OPENS && this.thread() !== null;
    }

    resolves(): boolean {
        return this.event in RESOLVES && this.thread() !== null;
    }

    thread(): string | null {
        const kind = OPENS[this.event] ?? RESOLVES[this.event] ?? null;
        const machine = this.machineId();
        switch (kind) {
            case 'monitor': {
                const id = this.monitorId();
                return id === null ? null : `monitor:${id}`;
            }
            case 'machine':
            case 'cpu':
            case 'memory':
                return machine === null ? null : `${kind}:${machine}`;
            case 'service': {
                const key = machine === null ? null : this.serviceKey();
                return machine === null || key === null ? null : `service:${machine}:${key}`;
            }
            case 'deploy':
            case 'backup': {
                const service = this.extra.service;
                return machine === null || typeof service !== 'string' ? null : `${kind}:${machine}:${service}`;
            }
            default:
                return null;
        }
    }

    monitorId(): number | null {
        const id = asRecord(this.extra.monitor).id;
        return isInt(id) ? id : null;
    }

    machineId(): number | null {
        const id = asRecord(this.extra.machine).id;
        return isInt(id) ? id : null;
    }

    serviceKey(): string | null {
        const key = typeof this.extra.service === 'string' ? undefined : asRecord(this.extra.service).key;
        return typeof key === 'string' && key !== '' ? key : null;
    }

    serviceName(): string | null {
        const name = typeof this.extra.service === 'string' ? undefined : asRecord(this.extra.service).name;
        return typeof name === 'string' && name !== '' ? name : this.serviceKey();
    }

    /** The buttons this alert gets, besides Open: only while something is wrong, and only ones that act on what it's about. */
    actions(): ChatAction[] {
        if (!this.bad) return [];
        const monitor = this.monitorId() !== null;
        const offline = this.event === 'machine.offline' && this.machineId() !== null;
        const out: ChatAction[] = [];
        if ((monitor && ['monitor.down', 'certificate.expiring'].includes(this.event)) || offline) out.push(ChatAction.CheckNow);
        if (this.serviceKey() !== null && this.machineId() !== null && ['service.down', 'service.crash_loop', 'monitor.down'].includes(this.event)) out.push(ChatAction.Restart);
        if ((monitor && this.event === 'monitor.down') || offline) out.push(ChatAction.Mute);
        return out;
    }

    /** What the buttons act on, kept with the message. */
    context(): Record<string, number | string> {
        const out: Record<string, number | string> = {};
        const values: [string, number | string | null][] = [
            ['monitor', this.monitorId()],
            ['machine', this.machineId()],
            ['service', this.serviceKey()],
            ['service_name', this.serviceName()],
        ];
        for (const [key, value] of values) if (value !== null) out[key] = value;
        return out;
    }

    label(action: ChatAction): string {
        switch (action) {
            case ChatAction.CheckNow:
                return 'Check now';
            case ChatAction.Restart:
                return 'Restart ' + mbStrimwidth(String(this.serviceName() ?? ''), 0, 40, '…');
            default:
                return 'Mute 1 hour';
        }
    }
}
