/**
 * App\Support\Integrations\Chat\ChatCommands: what the chat bots answer and do, the same
 * in every chat: /status and /machine read, and Check now, Restart and Mute act as the
 * linked member, only when their role lets them manage machines. Replies are plain text.
 *
 *   await ChatCommands.make().status(workspace);
 */
import { sql } from 'kysely';
import { Gate } from '@/server/auth/gate';
import { MaintenanceController } from '@/server/http/controllers/MaintenanceController';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { defer } from '@/server/laravel/defer';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { Activity } from '@/server/models/Activity';
import type { ChatPost } from '@/server/models/ChatPost';
import type { Integration } from '@/server/models/Integration';
import { IntegrationServer } from '@/server/models/IntegrationServer';
import { Machine } from '@/server/models/Machine';
import { Monitor } from '@/server/models/Monitor';
import type { MonitorCheck } from '@/server/models/MonitorCheck';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { Builder } from '@/server/orm/Builder';
import type { Model } from '@/server/orm/Model';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { WorkspaceHealth } from '@/server/support/Health/WorkspaceHealth';
import { MonitorAlerts } from '../../Monitors/MonitorAlerts';
import '../IntegrationProviders';
import { asList, asRecord, ctypeDigit, truthy } from '../php';
import { ChatAction } from './ChatAction';

const MAX_LINES = 12;

type Service = Record<string, unknown>;

export class ChatCommands {
    static readonly KEY = 'App\\Support\\Integrations\\Chat\\ChatCommands';

    static readonly PERMISSION = 'manageMachines';

    constructor(private readonly queue: DaemonJobQueue = DaemonJobQueue.make()) {}

    static make(): ChatCommands {
        return app.make<ChatCommands>(ChatCommands.KEY, () => new ChatCommands());
    }

    static help(): string {
        return [
            'ServerOS answers here:',
            '/status: machines, services and monitors that are down',
            '/machine <name>: how one machine is doing',
            '/checknow <monitor>: check a monitor now',
            '/mute <monitor> 1h: mute a monitor’s alerts (30m, 1h, 2h, 4h, 8h or 24h)',
            '/link <code>: link your chat account to your ServerOS account (the code is in your profile in ServerOS)',
            'The buttons on alerts and the commands that change something need a linked account whose role can manage machines.',
        ].join('\n');
    }

    static async allowed(workspace: Workspace, user: User | null): Promise<boolean> {
        return user !== null && (await Gate.forUser(user).allows(ChatCommands.PERMISSION, workspace));
    }

    static refusal(workspace: Workspace, user: User | null): string {
        return user === null
            ? `Link your account first: open your profile in ServerOS (${workspace.name}), make a code under Chat accounts, then send /link with it.`
            : `Your role in ${workspace.name} can’t do that. Ask an owner or admin.`;
    }

    async status(workspace: Workspace): Promise<string> {
        const machines = await workspace.machines().whereNotNull('uid').orderBy('name').get();
        const monitors = await workspace.monitors().where('paused', false).orderBy('name').get();
        const problems: string[] = [];
        let servicesDown = 0;

        for (const machine of machines) {
            if (!machine.isOnline()) {
                problems.push(machine.last_seen_at === null ? `${machine.name} hasn’t reported yet` : `${machine.name} stopped reporting ${machine.last_seen_at.diffForHumans()}`);
                continue;
            }
            for (const name of ChatCommands.downServices(machine)) {
                servicesDown++;
                problems.push(`${name} is down on ${machine.name}`);
            }
        }
        const monitorsDown = monitors.filter((m) => m.status === 'down');
        for (const monitor of monitorsDown) {
            problems.push(`${monitor.name} is down` + (truthy(monitor.last_error) ? `: ${monitor.last_error}` : ''));
        }

        const reporting = machines.filter((m) => m.isOnline()).length;
        let head: string;
        if (machines.length === 0 && monitors.length === 0) head = `${workspace.name} has no machines or monitors yet.`;
        else if (problems.length === 0) head = `All good in ${workspace.name}: ` + ChatCommands.count(machines.length, 'machine') + ' reporting, ' + ChatCommands.count(monitors.length, 'monitor') + ' up.';
        else
            head =
                `${workspace.name}: ${reporting} of ` +
                ChatCommands.count(machines.length, 'machine') +
                ' reporting, ' +
                ChatCommands.count(servicesDown, 'service') +
                ' down, ' +
                monitorsDown.length +
                ' of ' +
                ChatCommands.count(monitors.length, 'monitor') +
                ' down.';

        return ChatCommands.lines(head, problems, workspace.url('/machines'));
    }

    async machine(workspace: Workspace, reference: string): Promise<string> {
        const machine = await ChatCommands.find<Machine>(() => workspace.machines(), reference, 'machine', workspace);
        if (typeof machine === 'string') return machine;

        let state: string;
        if (machine.uid === null) state = 'hasn’t connected yet';
        else if (machine.isOnline()) state = 'is reporting';
        else if (machine.last_seen_at === null) state = 'hasn’t reported yet';
        else state = `stopped reporting ${machine.last_seen_at.diffForHumans()}`;

        const lines: string[] = [];
        if (machine.isOnline()) {
            const total = Math.trunc(Number(asRecord(machine.facts).memory_bytes ?? 0)) || 0;
            const memory = total > 0 && machine.memory_used_mb !== null ? Math.floor(((machine.memory_used_mb * 1048576) / total) * 100) + '%' : null;
            const disk = machine.volumes()[0] ?? null;
            const readings = [
                machine.cpu_percent !== null ? `CPU ${machine.cpu_percent}%` : null,
                memory !== null ? `memory ${memory}` : null,
                machine.disk_percent !== null ? `disk ${machine.disk_percent}%` + (disk ? ' (' + WorkspaceHealth.bytes(disk.total - disk.used) + ' free)' : '') : null,
            ].filter((v): v is string => truthy(v));
            lines.push(readings.length > 0 ? readings.join(', ') : 'No readings yet.');
            const services = await AppReleases.visible(machine);
            const down = ChatCommands.downServices(machine);
            lines.push(ChatCommands.count(services.length, 'service') + (down.length === 0 ? ', none down' : ', down: ' + down.join(', ')));
        }
        const monitors = await workspace.monitors().where('machine_id', machine.id).orderBy('name').get();
        if (monitors.length > 0) {
            lines.push('Monitors: ' + monitors.map((m) => `${m.name} ` + (m.paused ? 'paused' : m.status)).join(', '));
        }
        if (machine.inMaintenance()) {
            lines.push('In maintenance until ' + (machine.maintenance_until?.toDayDateTimeString() ?? '') + ' UTC, so it isn’t alerted.');
        }

        return ChatCommands.lines(`${machine.name} (${machine.environment}) ${state}.`, lines, workspace.url('/machines/' + machine.id));
    }

    async findMonitor(workspace: Workspace, reference: string): Promise<Monitor | string> {
        return ChatCommands.find<Monitor>(() => workspace.monitors().with('machine'), reference, 'monitor', workspace);
    }

    /** Runs the monitor's check after the reply has gone, then hands the result to then. */
    async checkNow(workspace: Workspace, user: User | null, monitor: Monitor, then: ((result: string) => unknown) | null = null): Promise<string> {
        if (!(await ChatCommands.allowed(workspace, user))) return ChatCommands.refusal(workspace, user);
        if (monitor.paused) return `${monitor.name} is paused, so it isn’t checked. Resume it in ServerOS first.`;
        if (!(await RateLimiter.attempt(`chat-check:${workspace.id}`, 20, () => true))) return 'That’s a lot of checks in a minute. Try again shortly.';

        await defer(async () => {
            const last = Math.trunc(Number((await monitor.checks().max('id')) ?? 0));
            await monitor.load('workspace');
            const { MonitorRunner } = await import('../../Monitors/MonitorRunner');
            await MonitorRunner.make().run([monitor]);
            const fresh = await monitor.fresh();
            const check = fresh === null ? null : await fresh.checks().where('id', '>', last).latest('id').first();
            if (then !== null && fresh !== null) {
                let result: string;
                if (check === null) result = `No result came back for ${fresh.name}.`;
                else if ((check as MonitorCheck).ok) result = `${fresh.name} is up` + (check.response_ms !== null ? ` (${check.response_ms} ms).` : '.');
                else if (fresh.status === 'down') result = `${fresh.name} is still down: ${fresh.last_error ?? ''}`;
                else result = `The check of ${fresh.name} failed (${fresh.last_error ?? ''}). It counts as down after ` + Math.max(1, Monitor.CONFIRM_AFTER - fresh.failures) + ' more in a row.';
                await then(result);
            }
        });

        return `Checking ${monitor.name} now.`;
    }

    async mute(workspace: Workspace, user: User | null, monitor: Monitor, minutes: number, chat: string): Promise<string> {
        if (!(await ChatCommands.allowed(workspace, user))) return ChatCommands.refusal(workspace, user);
        if (!MaintenanceController.DURATIONS.includes(minutes)) return 'Mute for 30m, 1h, 2h, 4h, 8h or 24h.';

        await monitor.forceFill({ muted_until: now().addMinutes(minutes) }).save();
        const machine = monitor.machine_id === null ? null : await monitor.related<Machine | null>('machine');
        await AuditContext.within({ via: chat }, () => Activity.record(workspace, 'monitor.mute', monitor.name, machine, user, { minutes }));

        return `Muted ${monitor.name}’s alerts for ` + MonitorAlerts.duration(minutes * 60) + '. It’s still checked.';
    }

    /** When a machine that stopped reporting last did, and what its cloud server said at the last sync. */
    async checkMachine(workspace: Workspace, user: User | null, machine: Machine): Promise<string> {
        if (!(await ChatCommands.allowed(workspace, user))) return ChatCommands.refusal(workspace, user);
        const server = await IntegrationServer.query().where('machine_id', machine.id).with('integration').first();
        const status = server !== null && server.details !== null && typeof server.details === 'object' ? String(asRecord(server.details).status ?? '') : '';

        let first: string;
        if (machine.isOnline()) first = `${machine.name} is reporting again.`;
        else if (machine.last_seen_at === null) first = `${machine.name} hasn’t reported yet.`;
        else first = `${machine.name} last reported ${machine.last_seen_at.diffForHumans()}.`;
        let second: string | null = null;
        if (server !== null && status !== '') {
            const integration = await server.related<Integration>('integration');
            second = `Its server at ${integration.integrationProvider().name()} was ${status} at the last sync` + (server.synced_at ? ' (' + server.synced_at.diffForHumans() + ').' : '.');
        }

        return [first, second].filter((v): v is string => truthy(v)).join(' ');
    }

    /** Maintenance for a while, so the machine isn't alerted. Not shown on status pages. */
    async muteMachine(workspace: Workspace, user: User | null, machine: Machine, minutes: number, chat: string): Promise<string> {
        if (!(await ChatCommands.allowed(workspace, user))) return ChatCommands.refusal(workspace, user);
        if (!MaintenanceController.DURATIONS.includes(minutes)) return 'Mute for 30m, 1h, 2h, 4h, 8h or 24h.';

        await machine.forceFill({ maintenance_until: now().addMinutes(minutes), maintenance_reason: null, maintenance_public: false }).save();
        await AuditContext.within({ via: chat }, () => Activity.record(workspace, 'machine.maintenance', machine.name, machine, user, { minutes, reason: null }));

        return `${machine.name} is in maintenance for ` + MonitorAlerts.duration(minutes * 60) + ', so it isn’t alerted. It isn’t shown on status pages.';
    }

    async restart(workspace: Workspace, user: User | null, machineId: number, key: string, chat: string): Promise<string> {
        if (!(await ChatCommands.allowed(workspace, user)) || user === null) return ChatCommands.refusal(workspace, user);
        const machine = await workspace.machines().find(machineId);
        if (!(machine instanceof Machine)) return 'That machine isn’t in this workspace any more.';
        const service = (await AppReleases.visible(machine)).find((s) => (s.key ?? null) === key);
        if (service === undefined) return `That service isn’t on ${machine.name} any more.`;
        const label = ServiceLabels.display(machine, service);
        const name = truthy(label) ? label : key;
        if (asRecord(service.details).managed !== 'true') return `ServerOS doesn’t control ${name} yet. Adopt it on its page in ServerOS first.`;
        const reason = await this.queue.unavailable(machine);
        if (reason !== null) return reason;

        try {
            await AuditContext.within({ via: chat }, () => this.queue.queue(machine, user, 'service_action', { type: 'service_action', service: key, action: 'restart' }, key));
        } catch (e) {
            if (e instanceof RuntimeException) return e.message;
            throw e;
        }

        return `Restarting ${name} on ${machine.name}.`;
    }

    /** A button on an alert. then gets the result of a check, once it's in. */
    async press(action: ChatAction, post: ChatPost, user: User | null, chat: string, then: ((result: string) => unknown) | null = null): Promise<string> {
        const workspace = await post.related<Workspace>('workspace');
        const monitorId = post.contextInt('monitor');
        const machineId = post.contextInt('machine');
        const monitor = monitorId === null ? null : await workspace.monitors().with('machine').find(monitorId);
        const machine = machineId === null ? null : await workspace.machines().find(machineId);
        const gone = monitorId !== null ? 'That monitor isn’t in this workspace any more.' : 'That machine isn’t in this workspace any more.';

        switch (action) {
            case ChatAction.CheckNow:
                if (monitor instanceof Monitor) return this.checkNow(workspace, user, monitor, then);
                if (monitorId === null && machine instanceof Machine) return this.checkMachine(workspace, user, machine);
                return gone;
            case ChatAction.Mute:
                if (monitor instanceof Monitor) return this.mute(workspace, user, monitor, 60, chat);
                if (monitorId === null && machine instanceof Machine) return this.muteMachine(workspace, user, machine, 60, chat);
                return gone;
            default:
                return machineId !== null && post.contextString('service') !== null
                    ? this.restart(workspace, user, machineId, String(post.contextString('service')), chat)
                    : 'This alert doesn’t say which service.';
        }
    }

    /** "1h", "30m", "2h", "1d", "90" (minutes) as minutes, or null. */
    static minutes(text: string | null): number | null {
        text = String(text ?? '').trim().toLowerCase();
        if (text === '') return 60;
        const m = /^(\d{1,4})\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)?$/.exec(text);
        if (m === null) return null;
        const unit = m[2] ?? 'm';
        const minutes = Number(m[1]) * (unit[0] === 'h' ? 60 : unit[0] === 'd' ? 1440 : 1);

        return MaintenanceController.DURATIONS.includes(minutes) ? minutes : null;
    }

    /** The names of the services the watcher saw stop and not come back. */
    private static downServices(machine: Machine): string[] {
        const services = asRecord(asRecord(machine.alert_state).services);
        const down = Object.keys(asRecord(services.down));
        const inventory = new Map<string, Service>();
        for (const s of asList(asRecord(machine.inventory).services ?? [])) {
            if (s !== null && typeof s === 'object' && !Array.isArray(s)) inventory.set(String(asRecord(s).key), s as Service);
        }

        return down.map((key) => {
            const service = inventory.get(key);
            if (service === undefined) return key;
            const label = ServiceLabels.display(machine, service);
            return truthy(label) ? label : key;
        });
    }

    private static async find<T extends Model>(query: () => Builder<T>, reference: string, what: string, workspace: Workspace): Promise<T | string> {
        reference = reference.trim();
        if (reference === '') return `Say which ${what}: /${what} <name>.`;
        if (ctypeDigit(reference)) {
            const found = await query().find(Number(reference));
            if (found !== null) return found;
        }
        const exact = await query().whereRaw(sql`lower(name) = ${reference.toLowerCase()}`).limit(2).get();
        if (exact.length === 1) return exact[0];
        // '!' as the escape character reads the same on SQLite, PostgreSQL and MySQL, unlike a backslash.
        const like = '%' + reference.toLowerCase().replace(/[!%_]/g, (c) => '!' + c) + '%';
        const close = await query().whereRaw(sql`lower(name) like ${like} escape '!'`).orderBy('name').limit(6).get();
        if (exact.length === 0 && close.length === 1) return close[0];

        return close.length === 0 ? `No ${what} called “${reference}” in ${workspace.name}.` : `Which ${what}? ` + close.map((m) => String(m.getAttribute('name'))).join(', ');
    }

    private static count(n: number, noun: string): string {
        return n + ' ' + noun + (n === 1 ? '' : 's');
    }

    private static lines(head: string, lines: string[], url: string): string {
        const more = lines.length - MAX_LINES;
        const shown = lines.slice(0, MAX_LINES).map((line) => '• ' + line);
        if (more > 0) shown.push(`and ${more} more`);

        return [head, ...shown, url].join('\n');
    }
}
