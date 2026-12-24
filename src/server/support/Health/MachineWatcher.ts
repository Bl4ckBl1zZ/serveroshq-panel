/**
 * App\Support\Health\MachineWatcher (app/Support/Health/MachineWatcher.php): alerts when a
 * machine stops reporting, fills its disk or runs high on memory for a while, and when that
 * clears; its services through ServiceWatcher. `alert_state` remembers what was sent.
 *
 *   await MachineWatcher.make().run();   // number of alerts sent (the machines:watch command)
 */
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { report } from '@/server/log';
import { MachineEnvironment } from '@/server/enums/MachineEnvironment';
import { Activity } from '@/server/models/Activity';
import { MachineSample } from '@/server/models/MachineSample';
import { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { MonitorAlerts } from '@/server/support/Monitors/MonitorAlerts';
import { incidentRouter, monitorAlerts, type AlertSender } from './alerts';
import { ServiceWatcher, type ServiceState } from './ServiceWatcher';
import { WorkspaceHealth } from './WorkspaceHealth';

type State = Record<string, unknown> & { offline?: number; disk?: number; memory?: number; memory_high?: number; cpu?: number; cpu_high?: number; services?: ServiceState };

export class MachineWatcher {
    static readonly phpClass = 'App\\Support\\Health\\MachineWatcher';

    static readonly OFFLINE_ALERT_SECONDS = 300;

    static readonly DISK_ALERT = 90;

    static readonly DISK_CLEAR = 85;

    static readonly MEMORY_ALERT = WorkspaceHealth.MEMORY_WARN;

    static readonly MEMORY_ALERT_MINUTES = 10;

    static readonly MEMORY_CLEAR = 85;

    static readonly CPU_ALERT = 90;
    static readonly CPU_ALERT_MINUTES = 10;
    static readonly CPU_CLEAR = 80;

    constructor(
        private readonly alerts: AlertSender = monitorAlerts(),
        private readonly services: ServiceWatcher = new ServiceWatcher(),
    ) {}

    static make(): MachineWatcher {
        return app.make<MachineWatcher>(MachineWatcher.phpClass, () => new MachineWatcher());
    }

    async run(): Promise<number> {
        let sent = 0;

        await Machine.query()
            .with('workspace')
            .whereNotNull('uid')
            .whereNotNull('last_seen_at')
            .orderBy('id')
            .chunk(200, async (machines) => {
                for (const machine of machines) {
                    // One machine's check failing (a report it sent in a shape nothing expects,
                    // say) must never stop the machines after it, in other workspaces too.
                    try {
                        if ((await machine.related<Workspace>('workspace')).isActive()) {
                            sent += await this.check(machine);
                        }
                    } catch (e) {
                        report(e);
                    }
                }
            });

        return sent;
    }

    async check(machine: Machine): Promise<number> {
        const state: State = JSON.parse(JSON.stringify(machine.alert_state ?? {})) as State;
        const before = JSON.stringify(machine.alert_state ?? {});
        let sent = 0;
        const workspace = await machine.related<Workspace>('workspace');
        const url = workspace.url(`/machines/${machine.id}`);
        const lastSeen = machine.last_seen_at!;
        const quiet = lastSeen.lt(now().subSeconds(MachineWatcher.OFFLINE_ALERT_SECONDS));
        const online = machine.isOnline();

        const watchOffline = machine.environment !== MachineEnvironment.Development;
        const maintenance = machine.inMaintenance();
        const about = { machine: { id: machine.id, name: machine.name } };

        if (quiet && watchOffline && state.offline === undefined && lastSeen.lt(now().subDay())) {
            state.offline = lastSeen.getTimestamp();
        } else if (quiet && watchOffline && state.offline === undefined && !maintenance) {
            state.offline = lastSeen.getTimestamp();
            await Activity.system(machine.workspace_id, 'machine.offline', machine.name, machine);
            await this.alerts.notify(workspace, 'machine.offline', `${machine.name} stopped reporting`, [
                `Nothing from it since ${lastSeen.diffForHumans()}.`,
                'It may be down or unreachable, or the ServerOS daemon stopped. Check it in your provider’s console; if it’s running, restart the daemon with “systemctl restart serverosd”.',
            ], url, true, 'Open the machine', about);
            await incidentRouter().machineOffline(machine);
            sent++;
        } else if (online && state.offline !== undefined) {
            const seconds = now().getTimestamp() - state.offline;
            delete state.offline;
            await Activity.system(machine.workspace_id, 'machine.online', machine.name, machine, { seconds });
            await incidentRouter().machineOnline(machine, seconds);
            const subject = `${machine.name} is reporting again`;
            const lines = [`Back after ${MonitorAlerts.duration(seconds)} without a report.`];
            if (maintenance) {
                await this.alerts.resolvedQuietly(workspace, 'machine.online', subject, lines, url, 'Open the machine', about);
            } else {
                await this.alerts.notify(workspace, 'machine.online', subject, lines, url, false, 'Open the machine', about);
            }
            sent += maintenance ? 0 : 1;
        }

        if (online && machine.disk_percent != null) {
            if (machine.disk_percent >= MachineWatcher.DISK_ALERT && state.disk === undefined && !maintenance) {
                state.disk = now().getTimestamp();
                const disk = machine.volumes()[0] ?? null;
                const free = disk ? WorkspaceHealth.bytes(disk.total - disk.used) : null;
                await Activity.system(machine.workspace_id, 'machine.disk_full', machine.name, machine, { percent: machine.disk_percent, mount: disk?.mount ?? null });
                await this.alerts.notify(workspace, 'machine.disk', `${machine.name}’s disk is ${machine.disk_percent}% full`, [
                    disk ? `${disk.mount === '/' ? 'The main disk' : `The disk at ${disk.mount}`} has ${free} left.` : 'It’s nearly out of space.',
                    'When it fills, databases stop writing and apps usually crash. “See what’s using it” on the machine’s page shows what’s filling it and what’s safe to clear, or resize the disk.',
                ], url, true, 'Open the machine', { machine: { id: machine.id, name: machine.name, disk_percent: machine.disk_percent } });
                sent++;
            } else if (machine.disk_percent < MachineWatcher.DISK_CLEAR && state.disk !== undefined) {
                delete state.disk;
            }
        }

        sent += await this.cpu(machine, workspace, state, online && !maintenance, url);
        sent += await this.memory(machine, workspace, state, online && !maintenance, url);

        if (online) {
            const stored = state.services;
            // A copy, as PHP's array is: a check that fails halfway leaves the stored state as it was.
            const services: ServiceState = stored !== undefined && stored !== null && !Array.isArray(stored) ? structuredClone(stored) : {};
            // What it reported about its services is the machine's own to write; its offline,
            // disk, memory and CPU alerts above are still kept if reading that fails.
            try {
                sent += await this.services.check(machine, services, maintenance);
                state.services = services;
            } catch (e) {
                report(e);
            }
        }

        if (JSON.stringify(state) !== before) {
            machine.forceFill({ alert_state: Object.keys(state).length === 0 ? null : (state as never) });
            await machine.saveQuietly();
        }

        return sent;
    }

    private async cpu(machine: Machine, workspace: Workspace, state: State, watch: boolean, url: string): Promise<number> {
        const percent = machine.cpu_percent;
        if (!watch || percent == null) {
            delete state.cpu_high;
            return 0;
        }
        const extra = { machine: { id: machine.id, name: machine.name, cpu_percent: percent } };
        if (percent >= MachineWatcher.CPU_ALERT) {
            const time = now().getTimestamp();
            state.cpu_high ??= time;
            if (state.cpu !== undefined) return 0;

            // A minute average can catch a dip between the watcher's readings.
            const dipped = await MachineSample.query().where('machine_id', machine.id)
                .where('ts', '>=', Math.floor(state.cpu_high / 60) * 60).where('cpu', '<', MachineWatcher.CPU_ALERT).exists();
            if (dipped) state.cpu_high = time;
            const seconds = time - state.cpu_high;
            if (seconds < MachineWatcher.CPU_ALERT_MINUTES * 60) return 0;
            state.cpu = time;
            await this.alerts.notify(workspace, 'machine.cpu', `${machine.name}’s CPU usage is at ${percent}%`, [
                `CPU usage has stayed at or above ${MachineWatcher.CPU_ALERT}% for ${MonitorAlerts.duration(seconds)}.`,
                'Check which services are using the most CPU on the machine page.',
            ], url, true, 'Open the machine', extra);
            return 1;
        }
        delete state.cpu_high;
        if (percent >= MachineWatcher.CPU_CLEAR || state.cpu === undefined) return 0;
        delete state.cpu;
        await this.alerts.notify(workspace, 'machine.cpu_ok', `${machine.name}’s CPU usage is back to normal`, [`It’s at ${percent}% now.`], url, false, 'Open the machine', extra);
        return 1;
    }

    private async memory(machine: Machine, workspace: Workspace, state: State, watch: boolean, url: string): Promise<number> {
        const total = Math.trunc(Number((machine.facts as Record<string, unknown> | null)?.memory_bytes ?? 0)) || 0;
        if (!watch || total <= 0 || machine.memory_used_mb == null) {
            delete state.memory_high;
            return 0;
        }
        const percent = Math.floor(((machine.memory_used_mb * 1048576) / total) * 100);
        const extra = { machine: { id: machine.id, name: machine.name, memory_percent: percent } };

        if (percent >= MachineWatcher.MEMORY_ALERT) {
            state.memory_high ??= now().getTimestamp();
            if (state.memory !== undefined || now().getTimestamp() - state.memory_high < MachineWatcher.MEMORY_ALERT_MINUTES * 60) {
                return 0;
            }
            state.memory = now().getTimestamp();
            await this.alerts.notify(workspace, 'machine.memory', `${machine.name} is using ${percent}% of its memory`, [
                `It’s been over ${MachineWatcher.MEMORY_ALERT}% for ${MonitorAlerts.duration(now().getTimestamp() - state.memory_high)}.`,
                'When memory runs out, Linux stops the biggest process, often your database. See which service uses most on the machine page, then give it a limit or move to a bigger server.',
            ], url, true, 'Open the machine', extra);

            return 1;
        }

        delete state.memory_high;
        if (percent < MachineWatcher.MEMORY_CLEAR && state.memory !== undefined) {
            delete state.memory;
            await this.alerts.notify(workspace, 'machine.memory_ok', `${machine.name}’s memory is back to normal`, [`It’s using ${percent}% now.`], url, false, 'Open the machine', extra);

            return 1;
        }

        return 0;
    }
}
