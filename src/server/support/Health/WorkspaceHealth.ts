/**
 * App\Support\Health\WorkspaceHealth (app/Support/Health/WorkspaceHealth.php): what
 * needs someone's attention in a workspace (machines, monitors, backups).
 *
 * Async where PHP lazy-loads (the machine's workspace, a monitor's muted state).
 */
import type { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { intval, strval } from '@/server/laravel/php';
import { httpBuildQuery, rawurlencode } from '@/server/httpClient/php';
import { MachineEnvironment } from '@/server/enums/MachineEnvironment';
import { Backup } from '@/server/models/Backup';
import type { Machine } from '@/server/models/Machine';
import type { Monitor } from '@/server/models/Monitor';
import { Monitor as MonitorModel } from '@/server/models/Monitor';
import type { Workspace } from '@/server/models/Workspace';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { Firewall } from '@/server/support/Firewall';
import { compareStrings } from '@/server/support/Machines/PackageUpdates';

export interface Issue {
    id: string;
    severity: string;
    title: string;
    detail: string;
    href: string;
    action: string;
    since: string | null;
    machineId: number | null;
    ask: string | null;
}

type Bag = Record<string, unknown>;

function keep(issues: Issue[], dismissed: Record<string, string | null>): Issue[] {
    return issues.filter((issue) => !Object.hasOwn(dismissed, issue.id) || dismissed[issue.id] !== issue.since);
}

export class WorkspaceHealth {
    static readonly CRITICAL = 'critical';

    static readonly WARNING = 'warning';

    static readonly NOTICE = 'notice';

    static readonly DISK_WARN = 85;

    static readonly DISK_CRITICAL = 95;

    static readonly MEMORY_WARN = 92;

    static readonly OFFLINE_AFTER_SECONDS = 120;

    /** Pass what the page has loaded already: the monitors (paused ones too) with their machine, and each machine's backups that ended in the last 14 days, newest first. */
    async issues(workspace: Workspace, machines: Machine[] | null = null, monitors: Monitor[] | null = null, recentBackups: Backup[] | null = null): Promise<Issue[]> {
        return keep(await this.all(workspace, machines, monitors, recentBackups), workspace.dismissed_issues ?? {});
    }

    async dismiss(workspace: Workspace, ids: string[]): Promise<number> {
        const current = new Map((await this.all(workspace)).map((issue) => [issue.id, issue]));
        const dismissed: Record<string, string | null> = {};
        for (const [id, since] of Object.entries(workspace.dismissed_issues ?? {})) {
            if (current.has(id)) dismissed[id] = since;
        }

        let marked = 0;
        for (const id of ids) {
            const issue = current.get(id);
            if (issue !== undefined) {
                dismissed[id] = issue.since;
                marked++;
            }
        }
        await workspace.forceFill({ dismissed_issues: Object.keys(dismissed).length > 0 ? dismissed : null }).save();

        return marked;
    }

    private async all(workspace: Workspace, machines: Machine[] | null = null, monitors: Monitor[] | null = null, recentBackups: Backup[] | null = null): Promise<Issue[]> {
        const list = machines ?? (await workspace.machines().get());
        const live = await AppReleases.forList(new Map(list.map((machine) => [machine.id, machine.inventory])));
        const issues: Issue[] = [];

        for (const machine of list) {
            let found = await this.machineIssues(machine, live.get(machine.id));
            if (machine.inMaintenance()) {
                found = found.map((issue) => ({ ...issue, severity: WorkspaceHealth.NOTICE }));
                found.unshift(
                    this.issue(
                        `machine-${machine.id}-maintenance`,
                        WorkspaceHealth.NOTICE,
                        `${machine.name} is in maintenance until ${(machine.maintenance_until as Carbon).format('H:i')} UTC`,
                        (machine.maintenance_reason ? `${machine.maintenance_reason.replace(/\.+$/, '')}. ` : '') +
                            'Alerts and automatic workflows about it are held until then; anything still wrong afterwards is alerted.',
                        `/machines/${machine.id}`,
                        'Open machine',
                        null,
                        machine,
                    ),
                );
            }
            issues.push(...found);
        }

        const active = monitors === null ? await workspace.monitors().with('machine').where('paused', false).get() : monitors.filter((monitor) => !monitor.paused);
        for (const monitor of active) {
            let found = this.monitorIssues(monitor);
            if (await monitor.muted()) {
                found = found.map((issue) => ({ ...issue, severity: WorkspaceHealth.NOTICE, title: `${issue.title} (muted)` }));
            }
            issues.push(...found);
        }

        issues.push(...(await this.backupIssues(list, recentBackups)));

        const rank: Record<string, number> = { [WorkspaceHealth.CRITICAL]: 0, [WorkspaceHealth.WARNING]: 1, [WorkspaceHealth.NOTICE]: 2 };
        issues.sort((a, b) => rank[a.severity] - rank[b.severity] || compareStrings(b.since ?? '', a.since ?? ''));

        return issues;
    }

    async forMachine(machine: Machine): Promise<Issue[]> {
        const workspace = await machine.related<Workspace>('workspace');

        return keep(await this.machineIssues(machine), workspace.dismissed_issues ?? {});
    }

    async aboutMachine(machine: Machine): Promise<Issue[]> {
        const workspace = await machine.related<Workspace>('workspace');
        let issues = [...(await this.machineIssues(machine)), ...(await this.backupIssues([machine]))];
        for (const monitor of await workspace.monitors().where('machine_id', machine.id).where('paused', false).get()) {
            const found = this.monitorIssues(monitor);
            issues.push(...((await monitor.muted()) ? found.map((issue) => ({ ...issue, severity: WorkspaceHealth.NOTICE })) : found));
        }
        if (machine.inMaintenance()) issues = issues.map((issue) => ({ ...issue, severity: WorkspaceHealth.NOTICE }));

        return keep(issues, workspace.dismissed_issues ?? {});
    }

    private async machineIssues(machine: Machine, live?: Record<string, string>): Promise<Issue[]> {
        if (machine.uid == null) return [];

        const href = `/machines/${machine.id}`;
        const issues: Issue[] = [];
        const production = machine.environment === MachineEnvironment.Production;

        if (machine.last_seen_at == null) {
            if (machine.created_at?.lt(now().subMinutes(15))) {
                issues.push(
                    this.issue(
                        `machine-${machine.id}-never`,
                        WorkspaceHealth.WARNING,
                        `${machine.name} never finished connecting`,
                        'The install started but the daemon hasn’t reported in. Run the install command again on the machine, and check it can reach the internet on port 443.',
                        href,
                        'Open machine',
                        machine.created_at,
                        machine,
                    ),
                );
            }

            return issues;
        }

        const offline = machine.disconnected_at != null || machine.last_seen_at.lt(now().subSeconds(WorkspaceHealth.OFFLINE_AFTER_SECONDS));
        if (offline) {
            const since = machine.disconnected_at ?? machine.last_seen_at;
            issues.push(
                this.issue(
                    `machine-${machine.id}-offline`,
                    production ? WorkspaceHealth.CRITICAL : WorkspaceHealth.WARNING,
                    `${machine.name} stopped reporting`,
                    'The machine may be down or unreachable, or the ServerOS daemon stopped. Check it in your provider’s console; if it’s up, run “systemctl restart serverosd” on it. What’s below is from before it went quiet.',
                    href,
                    'Open machine',
                    since,
                    machine,
                ),
            );
        }

        const disk = machine.volumes()[0] ?? null;
        if (disk !== null && machine.disk_percent != null && machine.disk_percent >= WorkspaceHealth.DISK_WARN) {
            const free = WorkspaceHealth.bytes(disk.total - disk.used);
            const mount = disk.mount === '/' ? 'Its main disk' : `The disk at ${disk.mount}`;
            issues.push(
                this.issue(
                    `machine-${machine.id}-disk`,
                    machine.disk_percent >= WorkspaceHealth.DISK_CRITICAL ? WorkspaceHealth.CRITICAL : WorkspaceHealth.WARNING,
                    `${machine.name} is ${machine.disk_percent}% full`,
                    `${mount} has ${free} left. When it fills, databases stop writing and apps usually crash. “See what’s using it” on the machine’s page shows the biggest folders and what’s safe to clear` +
                        (machine.hasDocker() ? ', like Docker images nobody runs' : '') +
                        '. If it’s data you need, resize the disk with your provider.',
                    href,
                    'Open machine',
                    null,
                    machine,
                    `${machine.name}’s disk is ${machine.disk_percent}% full. Find what’s using the space and free some safely. Ask me before deleting anything that isn’t clearly safe to remove.`,
                ),
            );
        }

        const exposed = Firewall.exposedDatabases(machine);
        if (exposed.length > 0) {
            const list = exposed.map((p) => `${p.what} (${p.port})`).join(', ');
            const maybe = exposed.every((p) => p.exposure === 'unknown');
            issues.push(
                this.issue(
                    `machine-${machine.id}-exposed-${exposed.map((p) => p.port).join('-')}`,
                    WorkspaceHealth.WARNING,
                    exposed.length === 1
                        ? `${exposed[0].what} on ${machine.name} ${maybe ? 'may be' : 'is'} open to the internet`
                        : `${exposed.length} databases on ${machine.name} ${maybe ? 'may be' : 'are'} open to the internet`,
                    `${list} ${exposed.length === 1 ? 'accepts' : 'accept'} connections from anywhere. Databases and caches should usually only be reachable from the machine itself or your own network: close the port from the machine’s Ports tab, or have it listen on 127.0.0.1.`,
                    `${href}/ports`,
                    'Review ports',
                    null,
                    machine,
                    `${list} on ${machine.name} can be reached from the internet. Find out how each is exposed (the firewall, Docker publishing it, or what it listens on), restrict it so only the machine and what needs it can connect, then scan the machine again and check it worked. Choose the least disruptive fix, and ask me before stopping, removing or re-creating anything.`,
                ),
            );
        }

        const alertState = (machine.alert_state ?? {}) as Bag;
        const watched = (alertState.services ?? {}) as Bag;
        const known: Record<string, { name: string; label: string }> = {};
        const visible = await AppReleases.visible(machine, null, live);
        for (const service of visible) {
            if (typeof service.key === 'string' && !service.hidden) {
                const name = strval(service.name ?? service.key);
                known[service.key] = { name, label: strval(service.label ?? service.app ?? name) };
            }
        }
        const logsHref = (key: string) => '/logs?' + httpBuildQuery({ machine: machine.id, service: known[key].name });
        for (const key of Object.keys((watched.looping ?? {}) as Bag)) {
            if (Object.hasOwn(known, key)) {
                issues.push(
                    this.issue(
                        `service-${machine.id}-${key}-loop`,
                        WorkspaceHealth.CRITICAL,
                        `${known[key].label} keeps restarting on ${machine.name}`,
                        'It starts, crashes and is started again. The error is in its logs, usually just before each restart: a missing setting, a database it can’t reach, or running out of memory.',
                        logsHref(key),
                        'See its logs',
                        null,
                        machine,
                        `${known[key].label} on ${machine.name} keeps restarting. Find out why from its logs and fix it.`,
                    ),
                );
            }
        }
        for (const [key, since] of Object.entries((watched.down ?? {}) as Bag)) {
            if (Object.hasOwn(known, key)) {
                issues.push(
                    this.issue(
                        `service-${machine.id}-${key}-down`,
                        production ? WorkspaceHealth.CRITICAL : WorkspaceHealth.WARNING,
                        `${known[key].label} stopped on ${machine.name}`,
                        'It was running and stopped without anyone stopping it from ServerOS. Its last log lines usually say why; start it again from its page once it’s fixed.',
                        logsHref(key),
                        'See its logs',
                        now().setTimestamp(intval(since)),
                        machine,
                        `${known[key].label} on ${machine.name} stopped on its own. Find out why from its logs, fix it and start it again.`,
                    ),
                );
            }
        }

        for (const service of visible) {
            const key = service.key ?? null;
            const details = (service.details ?? {}) as Bag;
            if (typeof key === 'string' && Object.hasOwn(known, key) && (details.needs_repair ?? null) === 'wings') {
                issues.push(
                    this.issue(
                        `service-${machine.id}-${key}-repair`,
                        WorkspaceHealth.WARNING,
                        `${known[key].label} needs repairing before it can start on ${machine.name}`,
                        'Pterodactyl set it up with files Wings creates each time it starts a server. Wings isn’t running any more, so Docker won’t start it. ServerOS can recreate it without those files and keep its data.',
                        `/machines/${machine.id}/services/${rawurlencode(key)}`,
                        'Repair it',
                        null,
                        machine,
                    ),
                );
            }
        }

        const memory = intval((machine.facts as Bag | null)?.memory_bytes ?? 0);
        if (!offline && memory > 0 && machine.memory_used_mb != null) {
            const percent = Math.floor(((machine.memory_used_mb * 1048576) / memory) * 100);
            if (percent >= WorkspaceHealth.MEMORY_WARN) {
                issues.push(
                    this.issue(
                        `machine-${machine.id}-memory`,
                        WorkspaceHealth.WARNING,
                        `${machine.name} is using ${percent}% of its memory`,
                        'When memory runs out, Linux stops the biggest process, often your database. See which service uses most on the machine page, then give it a limit or move to a bigger server.',
                        href,
                        'See services',
                        null,
                        machine,
                    ),
                );
            }
        }

        return issues;
    }

    private monitorIssues(monitor: Monitor): Issue[] {
        const href = `/monitors/${monitor.id}`;
        const issues: Issue[] = [];

        if (monitor.status === 'down') {
            issues.push(
                this.issue(
                    `monitor-${monitor.id}-down`,
                    WorkspaceHealth.CRITICAL,
                    `${monitor.name} is down`,
                    `${monitor.last_error ?? 'Checks are failing.'} Visitors to ${monitor.target()} are likely seeing an error.`,
                    href,
                    'Open monitor',
                    monitor.status_changed_at,
                    null,
                ),
            );
        }

        if (monitor.ssl_expires_at != null && monitor.ssl_expires_at.lt(now().addDays(MonitorModel.SSL_WARN_DAYS))) {
            const days = Math.floor(now().diffInDays(monitor.ssl_expires_at, false));
            issues.push(
                this.issue(
                    `monitor-${monitor.id}-certificate`,
                    days <= 3 ? WorkspaceHealth.CRITICAL : WorkspaceHealth.WARNING,
                    days < 0 ? `${monitor.name}’s certificate has expired` : `${monitor.name}’s certificate expires in ${days} ${days === 1 ? 'day' : 'days'}`,
                    'Browsers block sites with an expired certificate. If it renews automatically (Let’s Encrypt, Caddy), check that renewal is working; otherwise renew it with whoever issued it.',
                    href,
                    'Open monitor',
                    null,
                    null,
                ),
            );
        }

        return issues;
    }

    private async backupIssues(machines: Machine[], recent: Backup[] | null = null): Promise<Issue[]> {
        if (machines.length === 0) return [];
        const issues: Issue[] = [];
        const rows = recent ?? await Backup.query()
            .whereIn(
                'machine_id',
                machines.map((m) => m.id),
            )
            .whereIn('state', ['succeeded', 'failed'])
            .where('created_at', '>=', now().subDays(14))
            .orderByDesc('id')
            .select('id', 'machine_id', 'state', 'error', 'finished_at', 'created_at')
            .get();
        const latest = new Map<number, Backup>();
        for (const row of rows) if (!latest.has(row.machine_id)) latest.set(row.machine_id, row);

        for (const machine of machines) {
            if (machine.uid == null) continue;

            const last = latest.get(machine.id) ?? null;
            if (last?.state === 'failed') {
                issues.push(
                    this.issue(
                        `backup-${machine.id}-failed`,
                        WorkspaceHealth.WARNING,
                        `The last backup of ${machine.name} failed`,
                        (last.error ? `${last.error.replace(/\.+$/, '')}. ` : '') + 'Until one succeeds, a mistake or a lost machine can’t be undone.',
                        '/backups',
                        'Open backups',
                        last.finished_at ?? last.created_at,
                        machine,
                    ),
                );
                continue;
            }

            if (machine.backup_schedule !== 'off') {
                const hours = machine.backup_schedule === 'weekly' ? 24 * 8 : 36;
                const reference = machine.last_backup_at ?? machine.created_at;
                if (reference != null && reference.lt(now().subHours(hours))) {
                    issues.push(
                        this.issue(
                            `backup-${machine.id}-overdue`,
                            WorkspaceHealth.WARNING,
                            `${machine.name} hasn’t been backed up ` + (machine.last_backup_at ? `since ${machine.last_backup_at.diffForHumans()}` : 'yet'),
                            `It’s set to back up ${machine.backup_schedule}, but no backup has finished. The machine may be offline, or the destination unreachable.`,
                            '/backups',
                            'Open backups',
                            null,
                            machine,
                        ),
                    );
                }
                continue;
            }

            if (machine.environment === MachineEnvironment.Production && machine.backupableServices().length > 0) {
                issues.push(
                    this.issue(
                        `backup-${machine.id}-off`,
                        WorkspaceHealth.NOTICE,
                        `${machine.name} isn’t backed up`,
                        'It runs production services with nothing to restore from if the disk fails or someone deletes the wrong thing. Choose a destination and a schedule; it takes a minute.',
                        '/backups',
                        'Set up backups',
                        null,
                        machine,
                    ),
                );
            }
        }

        return issues;
    }

    private issue(
        id: string,
        severity: string,
        title: string,
        detail: string,
        href: string,
        action: string,
        since: Carbon | null | undefined,
        machine: Machine | null,
        ask: string | null = null,
    ): Issue {
        return {
            id,
            severity,
            title,
            detail,
            href,
            action,
            since: since?.toIso8601String() ?? null,
            machineId: machine?.id ?? null,
            ask,
        };
    }

    static bytes(bytes: number): string {
        const units = ['B', 'KB', 'MB', 'GB', 'TB'];
        let i = 0;
        let value = Math.max(0, bytes);
        while (value >= 1024 && i < units.length - 1) {
            value /= 1024;
            i++;
        }
        const rounded = value >= 10 || i === 0 ? Math.round(value) : Math.round(value * 10) / 10;

        return `${rounded} ${units[i]}`;
    }
}
