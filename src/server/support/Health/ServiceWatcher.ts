/**
 * App\Support\Health\ServiceWatcher (app/Support/Health/ServiceWatcher.php): alerts when a
 * service that was running stops by itself, comes back, or keeps restarting. MachineWatcher
 * runs it for each online machine with that machine's alert state, which it changes in place.
 */
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { MonitorAlerts } from '@/server/support/Monitors/MonitorAlerts';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { monitorAlerts, type AlertSender } from './alerts';

type Bag = Record<string, unknown>;
type Service = Record<string, unknown>;

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object';
const values = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : []);

/** The per-machine state ServiceWatcher keeps in `alert_state` (beside MachineWatcher's). */
export interface ServiceState {
    running?: string[];
    down?: Record<string, number>;
    restarts?: Record<string, [number, number]>;
    looping?: Record<string, number>;
    rescan_at?: number;
}

export class ServiceWatcher {
    static readonly LOOP_RESTARTS = 3;

    static readonly LOOP_WINDOW_SECONDS = 900;

    static readonly LOOP_SETTLED_SECONDS = 1800;

    static readonly RESCAN_EVERY_SECONDS = 600;

    constructor(
        private readonly alerts: AlertSender = monitorAlerts(),
        private readonly queue: DaemonJobQueue = DaemonJobQueue.make(),
    ) {}

    async check(machine: Machine, state: ServiceState, maintenance = false): Promise<number> {
        const inventory: Record<string, Service> = {};
        for (const service of values(machine.inventory?.services)) {
            if (isRecord(service) && !Array.isArray(service) && typeof service.key === 'string' && /^(docker|systemd):/.test(service.key)
                && !(await AppReleases.retired(machine, service)) && !ServiceLabels.isHidden(machine, service)
                // A copy is the app: scaling stops and starts copies, and
                // starts again any that stop by themselves.
                && !AppReleases.isCopy(service)) {
                inventory[service.key] = service;
            }
        }
        if (Object.keys(inventory).length === 0) return 0;

        // PHP stores an empty map as a JSON list: read either as a map.
        if (Array.isArray(state.down)) state.down = { ...state.down };
        if (Array.isArray(state.restarts)) state.restarts = { ...state.restarts };
        if (Array.isArray(state.looping)) state.looping = { ...state.looping };
        let sent = 0;
        const at = now().getTimestamp();
        const stats = (machine.service_stats ?? {}) as Record<string, Bag>;

        await this.askForScanIfMissing(machine, inventory, stats, state, at);

        const running = Object.keys(inventory).filter((key) => ['running', 'restarting'].includes(inventory[key].status as string));
        const previous = state.running ?? null;
        state.down ??= {};

        if (Array.isArray(previous) && !maintenance) {
            for (const key of previous.filter((k) => !running.includes(k))) {
                const service = inventory[key] ?? null;
                if (service === null || !['stopped', 'failed'].includes(service.status as string) || key in state.down) continue;
                if ((await this.stoppedOnPurpose(machine, key)) || ServiceWatcher.replacedSwarmTask(inventory, running, key)) continue;

                state.down[key] = at;
                const name = ServiceWatcher.label(machine, service, key);
                await Activity.system(machine.workspace_id, 'service.down', name, machine, { status: service.status, key });
                await this.alert(machine, key, name, 'service.down', `${name} stopped on ${machine.name}`, [
                    service.status === 'failed' ? 'It was running and has now failed.' : 'It was running and has now stopped, and nobody stopped it from ServerOS.',
                    'Its logs usually say why: a crash, running out of memory, or a bad config after a change.',
                ], true);
                sent++;
            }
        }

        for (const [key, since] of Object.entries(state.down)) {
            if (!(key in inventory) || ServiceWatcher.replacedSwarmTask(inventory, running, key)) {
                delete state.down[key];
            } else if (running.includes(key)) {
                delete state.down[key];
                const name = ServiceWatcher.label(machine, inventory[key], key);
                await Activity.system(machine.workspace_id, 'service.up', name, machine, { seconds: at - since, key });
                if (maintenance) continue;
                await this.alert(machine, key, name, 'service.up', `${name} is running again on ${machine.name}`, [`Back after ${MonitorAlerts.duration(at - since)}.`], false);
                sent++;
            }
        }
        if (!maintenance || !Array.isArray(previous)) {
            state.running = running;
        }

        state.restarts ??= {};
        state.looping ??= {};
        for (const [key, stat] of Object.entries(stats)) {
            const count = isRecord(stat) && Number.isInteger(stat.restarts) ? (stat.restarts as number) : null;
            if (count === null || !(key in inventory)) continue;

            const baseline = state.restarts[key] ?? null;
            if (!Array.isArray(baseline) || !Number.isInteger(baseline[0]) || !Number.isInteger(baseline[1]) || count < baseline[0] || maintenance) {
                state.restarts[key] = [count, at];
                continue;
            }
            const [base, since] = baseline;
            const looping = key in state.looping;

            if (count - base >= ServiceWatcher.LOOP_RESTARTS && at - since <= ServiceWatcher.LOOP_WINDOW_SECONDS) {
                state.restarts[key] = [count, at];
                if (looping) continue;

                state.looping[key] = at;
                const name = ServiceWatcher.label(machine, inventory[key], key);
                const restarts = count - base;
                await Activity.system(machine.workspace_id, 'service.crash_loop', name, machine, { restarts, key });
                await this.alert(machine, key, name, 'service.crash_loop', `${name} keeps restarting on ${machine.name}`, [
                    `It restarted ${restarts} times in ${MonitorAlerts.duration(Math.max(60, at - since))}: it starts, crashes and is started again.`,
                    'The error is in its logs, usually in the last lines before each restart.',
                ], true);
                sent++;
            } else if (count === base && looping && at - since >= ServiceWatcher.LOOP_SETTLED_SECONDS) {
                delete state.looping[key];
                state.restarts[key] = [count, at];
            } else if (at - since > ServiceWatcher.LOOP_WINDOW_SECONDS && !(looping && count === base)) {
                state.restarts[key] = [count, at];
            }
        }
        for (const key of Object.keys(state.restarts)) {
            if (!(key in inventory)) {
                delete state.restarts[key];
                delete state.looping[key];
            }
        }

        return sent;
    }

    private async askForScanIfMissing(machine: Machine, inventory: Record<string, Service>, stats: Record<string, Bag>, state: ServiceState, at: number): Promise<void> {
        let latest = 0;
        for (const stat of Object.values(stats)) {
            latest = Math.max(latest, isRecord(stat) ? Math.trunc(Number(stat.at ?? 0)) || 0 : 0);
        }
        if (latest === 0 || at - (state.rescan_at ?? 0) < ServiceWatcher.RESCAN_EVERY_SECONDS) return;

        let missing = false;
        for (const [key, service] of Object.entries(inventory)) {
            if ((service.status ?? null) === 'running' && (!(key in stats) || (Math.trunc(Number(stats[key]?.at ?? 0)) || 0) < latest - 120)) {
                missing = true;
                break;
            }
        }
        if (!missing) return;

        const workspace = await machine.related<Workspace>('workspace');
        const owner = await workspace.related<User | null>('owner');
        if (owner === null || (await this.queue.unavailable(machine)) !== null) return;

        state.rescan_at = at;
        try {
            await this.queue.queue(machine, owner, 'discover', { type: 'discover' }, null, 120);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
        }
    }

    static replacedSwarmTask(inventory: Record<string, Service>, running: string[], key: string): boolean {
        const slot = ServiceWatcher.swarmSlot(inventory[key]?.name ?? null);
        if (slot === null) return false;

        return running.some((other) => other !== key && ServiceWatcher.swarmSlot(inventory[other]?.name ?? null) === slot);
    }

    private static swarmSlot(name: unknown): string | null {
        const m = typeof name === 'string' ? /^\/?(.+\.(?:\d+|[a-z0-9]{25}))\.[a-z0-9]{25}\n?$/.exec(name) : null;
        return m === null ? null : m[1];
    }

    private async stoppedOnPurpose(machine: Machine, key: string): Promise<boolean> {
        const job = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('service', key)
            .whereIn('kind', ['service_action', 'service_remove'])
            .where('created_at', '>=', now().subDay())
            .latest()
            .first();
        const spec = isRecord(job?.command?.job) ? (job.command.job as Bag) : {};

        return job !== null && (job.kind === 'service_remove' || (spec.action ?? null) === 'stop');
    }

    private async alert(machine: Machine, key: string, name: string, event: string, subject: string, lines: string[], bad: boolean): Promise<void> {
        const workspace = await machine.related<Workspace>('workspace');
        const url = workspace.url(`/machines/${machine.id}/services/${key}`);
        await this.alerts.notify(workspace, event, subject, lines, url, bad, 'Open the service', {
            machine: { id: machine.id, name: machine.name },
            service: { key, name },
        });
    }

    private static label(machine: Machine, service: Service, key: string): string {
        return ServiceLabels.display(machine, service) || key;
    }
}
