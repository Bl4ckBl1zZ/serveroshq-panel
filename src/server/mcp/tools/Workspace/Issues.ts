/** App\Mcp\Tools\Workspace\Issues: the Home's "Needs attention" list, as tools show it. */
import type { Machine } from '@/server/models/Machine';
import type { Monitor } from '@/server/models/Monitor';
import { WorkspaceHealth, type Issue } from '@/server/support/Health/WorkspaceHealth';
import type { McpContext } from '../../McpContext';

export interface ParsedIssue {
    kind: string;
    machineId: number | null;
    monitorId: number | null;
    serviceKey: string | null;
}

const rawurlencode = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

export class Issues {
    static readonly SEVERITIES = [WorkspaceHealth.CRITICAL, WorkspaceHealth.WARNING, WorkspaceHealth.NOTICE];

    private readonly health = new WorkspaceHealth();

    async current(context: McpContext): Promise<Issue[]> {
        const machines = await context.workspace.machines().orderBy('name').get();
        return this.health.issues(context.workspace, machines);
    }

    async present(context: McpContext, issues: Issue[]): Promise<Record<string, unknown>[]> {
        const machines = new Map((await context.workspace.machines().get()).map((m) => [m.id, m]));
        const monitorIds = [...new Set(issues.map((i) => Issues.parse(i.id).monitorId).filter((id): id is number => id !== null && id !== 0))];
        const monitors =
            monitorIds.length === 0 ? new Map<number, Monitor>() : new Map((await context.workspace.monitors().with('machine').whereIn('id', monitorIds).get()).map((m) => [m.id, m]));

        const out: Record<string, unknown>[] = [];
        for (const issue of issues) out.push(await this.one(context, issue, machines, monitors));
        return out;
    }

    private async one(context: McpContext, issue: Issue, machines: Map<number, Machine>, monitors: Map<number, Monitor>): Promise<Record<string, unknown>> {
        const parsed = Issues.parse(issue.id);
        const machineId = issue.machineId ?? parsed.machineId;
        let machine: Machine | null = machineId !== null ? (machines.get(machineId) ?? null) : null;
        const monitor = parsed.monitorId !== null ? (monitors.get(parsed.monitorId) ?? null) : null;
        const monitorMachine = monitor ? await monitor.related<Machine | null>('machine') : null;
        machine ??= monitorMachine;

        let service: Record<string, unknown> | null = null;
        if (machine !== null && parsed.serviceKey !== null) {
            const entry = (await context.services(machine)).find((s) => s.key === parsed.serviceKey) ?? null;
            const described = entry !== null ? await context.describeService(machine, entry) : null;
            const app = (described?.app ?? null) as string | null;
            service = {
                key: parsed.serviceKey,
                name: described?.display ?? parsed.serviceKey,
                url: context.url(`/machines/${machine.id}/services/${rawurlencode(app ? `app:${app}` : parsed.serviceKey)}`),
            };
        }

        return {
            id: issue.id,
            severity: issue.severity,
            kind: parsed.kind,
            title: issue.title,
            detail: issue.detail,
            fix: this.fix(parsed.kind, machine, monitor, monitorMachine),
            since: issue.since,
            machine: machine ? { id: machine.id, name: machine.name } : null,
            service,
            monitor: monitor ? { id: monitor.id, name: monitor.name, target: monitor.target() } : null,
            action: issue.action,
            url: context.url(issue.href),
        };
    }

    static parse(id: string): ParsedIssue {
        const out: ParsedIssue = { kind: 'other', machineId: null, monitorId: null, serviceKey: null };
        let m = /^machine-(\d+)-(maintenance|never|offline|disk|memory)$/.exec(id);
        if (m) return { ...out, kind: 'machine.' + (m[2] === 'never' ? 'never_connected' : m[2]), machineId: Number(m[1]) };
        m = /^service-(\d+)-(.+)-(loop|down|repair)$/s.exec(id);
        if (m) {
            const kind = ({ loop: 'service.crash_loop', down: 'service.down', repair: 'service.needs_repair' } as Record<string, string>)[m[3]];
            return { ...out, kind, machineId: Number(m[1]), serviceKey: m[2] };
        }
        m = /^monitor-(\d+)-(down|certificate)$/.exec(id);
        if (m) return { ...out, kind: 'monitor.' + m[2], monitorId: Number(m[1]) };
        m = /^backup-(\d+)-(failed|overdue|off)$/.exec(id);
        if (m) return { ...out, kind: 'backup.' + m[2], machineId: Number(m[1]) };
        return out;
    }

    private fix(kind: string, machine: Machine | null, monitor: Monitor | null, monitorMachine: Machine | null): string | null {
        const disk = machine?.volumes()[0] ?? null;
        switch (kind) {
            case 'machine.maintenance':
                return 'Nothing to fix: alerts about it are held while the work goes on. End the maintenance early once it’s done.';
            case 'machine.never_connected':
                return 'Run the install command again on the machine, and check it can reach the internet on port 443.';
            case 'machine.offline':
                return `Check the machine in ${machine?.provider ? `${machine.provider}’s` : 'the provider’s'} console; if it’s up, run “systemctl restart serverosd” on it.`;
            case 'machine.disk':
                return (
                    'Free space' +
                    (disk !== null ? ` on ${disk.mount} (${WorkspaceHealth.bytes(Math.trunc(disk.total) - Math.trunc(disk.used))} left)` : '') +
                    ': call get_disk_usage to see the biggest folders and what’s safe to clear, show the person, and let them choose; or resize the disk with the provider.'
                );
            case 'machine.memory':
                return 'See which service uses the most memory, then give it a limit or move to a bigger machine.';
            case 'service.crash_loop':
                return 'Read its logs just before a restart for the error: often a missing setting, a database it can’t reach, or running out of memory. Fix that rather than restarting it again.';
            case 'service.down':
                return 'Read its last log lines for why it stopped; once that’s fixed, start it again.';
            case 'service.needs_repair':
                return 'Ask the person, then repair_service: it recreates the container without the Wings files, with the same image, settings and data, and restart: unless-stopped.';
            case 'monitor.down':
                return (
                    `Check that what serves ${monitor?.target() ?? 'it'} is running` +
                    (monitorMachine ? ` on ${monitorMachine.name}` : '') +
                    ', and its logs.' +
                    (monitor?.last_error ? ` Last error: ${monitor.last_error}` : '')
                );
            case 'monitor.certificate':
                return `Renew the certificate${monitor?.target() ? ` for ${monitor.target()}` : ''}; if it renews on its own (Let’s Encrypt, Caddy), find out why renewal stopped.`;
            case 'backup.failed':
                return 'Fix what made it fail (often the destination’s credentials, space or reachability), then run a backup again.';
            case 'backup.overdue':
                return `Check ${machine ? machine.name : 'the machine'} is online and its backup destination is reachable, then run a backup.`;
            case 'backup.off':
                return `Choose a backup destination and a schedule for ${machine ? machine.name : 'it'} on the Backups page.`;
            default:
                return null;
        }
    }
}
