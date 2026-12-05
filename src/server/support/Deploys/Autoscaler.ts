/**
 * App\Support\Deploys\Autoscaler (app/Support/Deploys/Autoscaler.php): keeps apps with
 * auto-scaling on at as many copies as their CPU needs, within their minimum and maximum.
 * Run every minute (apps:autoscale).
 *
 * CPU is measured per copy, as a share of the CPU each copy may use (its limit, or one CPU
 * when it has none). Up fast (two minutes over the target), down slowly (one copy at a time,
 * every minute of the last ten under it), and it holds steady when anything is in doubt.
 * Every decision, holds included, goes in the app's scaling log.
 */
import { Gate } from '@/server/auth/gate';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { blank } from '@/server/laravel/validation/support';
import { report } from '@/server/log';
import type { AppRemote } from '@/server/models/AppRemote';
import { AppScalingEvent } from '@/server/models/AppScalingEvent';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import { ServiceSample } from '@/server/models/ServiceSample';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { AppDeploys } from './AppDeploys';
import { AppLimits } from './AppLimits';
import { AppNodes } from './AppNodes';
import { AppReleases } from './AppReleases';
import { AppScaling, type ScalingSetting } from './AppScaling';
import { ScalingReason } from './ScalingReason';

type Bag = Record<string, unknown>;

export type Group = [Machine, string[]];

export interface Decision {
    action: string;
    from: number;
    to: number;
    reason: ScalingReason;
    metrics: Bag | null;
}

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);

const valuesOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : []);

/** PHP's round($x, 1). */
const round1 = (x: number): number => {
    const r = Math.round(Math.abs(x) * 10 + 1e-9) / 10;
    return x < 0 ? -r : r;
};

/** A datetime column's max() as a timestamp (CarbonImmutable::parse). */
const timestampOf = (value: unknown): number | null => (value === null || value === undefined ? null : Carbon.parse(value as string).getTimestamp());

export class Autoscaler {
    static readonly phpClass = 'App\\Support\\Deploys\\Autoscaler';

    static readonly UP_WINDOW = 120;

    static readonly DOWN_WINDOW = 600;

    static readonly UP_COOLDOWN = 60;

    /** A scale down waits this long after any change: the whole window. */
    static readonly DOWN_COOLDOWN = Autoscaler.DOWN_WINDOW;

    /** Usage older than this counts as missing. */
    static readonly FRESH = 90;

    static readonly TOLERANCE = 0.1;

    /** A copy missing from the machine's list of services this long after the last change was done has stopped, and is started again. */
    static readonly SETTLE = 120;

    /** Tries at starting stopped copies again in half an hour before it holds. */
    static readonly RESTARTS = 3;

    /** Failed scale ups in a row within half an hour before it holds. */
    static readonly FAILED_UPS = 3;

    constructor(
        private readonly injectedScaling: AppScaling | null = null,
        private readonly injectedQueue: DaemonJobQueue | null = null,
    ) {}

    /** app(Autoscaler::class). */
    static make(): Autoscaler {
        return app.make<Autoscaler>(Autoscaler.phpClass, () => new Autoscaler());
    }

    private get scaling(): AppScaling {
        return this.injectedScaling ?? AppScaling.make();
    }

    private get queue(): DaemonJobQueue {
        return this.injectedQueue ?? DaemonJobQueue.make();
    }

    /**
     * Each copy's CPU, as a percentage of what it may use, by sample time (rounded to the
     * minute when `perMinute`), averaged over the copies. A copy with no sample in a bucket
     * counts at its reading just before, or, before its first one, just after.
     */
    private static async series(entry: Machine, appName: string, groups: Group[], since: number, perMinute: boolean): Promise<Map<number, number>> {
        const limit = AppLimits.setting(entry, appName)?.cpus ?? null;
        const byCopy = new Map<string, Map<number, number[]>>();
        const times = new Set<number>();
        for (const [machine, keys] of groups) {
            if (keys.length === 0) continue;
            const cores = Math.max(1, Math.trunc(Number((machine.facts as Bag | null)?.cpu_cores ?? 1)) || 0);
            const allowed = limit !== null && limit > 0 ? Math.min(limit, cores) : 1.0;
            const rows = await ServiceSample.query()
                .where('machine_id', machine.id)
                .whereIn('service', keys)
                .where('ts', '>=', since)
                .whereNotNull('cpu')
                .select('service', 'ts', 'cpu')
                .get();
            for (const row of rows) {
                const ts = Math.trunc(Number(row.ts));
                const at = perMinute ? Math.floor(ts / 60) * 60 : Math.floor(ts / ServiceSample.EVERY_SECONDS) * ServiceSample.EVERY_SECONDS;
                const key = `${machine.id}|${row.service}`;
                let buckets = byCopy.get(key);
                if (buckets === undefined) {
                    buckets = new Map();
                    byCopy.set(key, buckets);
                }
                buckets.set(at, [...(buckets.get(at) ?? []), ((Number(row.cpu) * cores) / 100 / allowed) * 100]);
                times.add(at);
            }
        }
        if (byCopy.size === 0) return new Map();
        const sortedTimes = [...times].sort((a, b) => a - b);

        const sums = new Map<number, number>(sortedTimes.map((at) => [at, 0]));
        for (const buckets of byCopy.values()) {
            const means = new Map([...buckets].sort((a, b) => a[0] - b[0]).map(([at, v]) => [at, v.reduce((x, y) => x + y, 0) / v.length]));
            let last = means.values().next().value as number;
            for (const at of sortedTimes) {
                last = means.get(at) ?? last;
                sums.set(at, (sums.get(at) ?? 0) + last);
            }
        }

        return new Map([...sums].map(([at, sum]) => [at, sum / byCopy.size]));
    }

    /** The app's copies on each machine: its own, and others' it runs on. */
    static async groups(entry: Machine, appName: string): Promise<Group[]> {
        const groups: Group[] = [[entry, await AppScaling.containers(entry, appName)]];
        for (const row of await AppNodes.rows(entry, appName)) {
            if (row.replicas > 0 && !['failed', 'lost'].includes(row.state)) {
                const node = await row.related<Machine>('node');
                groups.push([node, await AppScaling.containers(node, appName)]);
            }
        }

        return groups;
    }

    /** Average CPU a copy used since `since`, as a percentage of what it may use. Null without any usage. */
    static async utilization(entry: Machine, appName: string, groups: Group[], since: number): Promise<number | null> {
        const series = [...(await Autoscaler.series(entry, appName, groups, since, false)).values()];

        return series.length === 0 ? null : round1(series.reduce((a, b) => a + b, 0) / series.length);
    }

    /** The busiest minute since `since`. */
    static async peak(entry: Machine, appName: string, groups: Group[], since: number): Promise<number | null> {
        const series = [...(await Autoscaler.series(entry, appName, groups, since, true)).values()];

        return series.length === 0 ? null : round1(Math.max(...series));
    }

    /** What to do with one app now. Null when auto-scaling is off. */
    async decide(machine: Machine, appName: string, at: number | null = null): Promise<Decision | null> {
        // Deciding changes nothing: the copies elsewhere are read once.
        return AppNodes.remembering(() => this.decideNow(machine, appName, at ?? now().getTimestamp()));
    }

    private async decideNow(machine: Machine, appName: string, at: number): Promise<Decision | null> {
        const setting = await AppScaling.setting(machine, appName);
        if (setting.mode === 'manual') return this.repair(machine, appName);
        if (setting.mode !== 'auto') return null;
        const from = await AppScaling.total(machine, appName);
        const hold = (reason: ScalingReason, metrics: Bag | null = null): Decision => ({ action: 'hold', from, to: from, reason, metrics });

        const unavailable = await AppScaling.unavailableReason(machine, appName, await AppDeploys.spec(machine, appName));
        if (unavailable !== null) return { action: 'refused', from, to: from, reason: unavailable, metrics: null };
        // Stopped by hand: it stays stopped, below its minimum too.
        if (await AppScaling.stoppedByHand(machine, appName)) {
            return hold(ScalingReason.of('Holding steady: the app was stopped. Start it again to scale it.'));
        }
        if (!machine.isReporting()) {
            return hold(ScalingReason.of('Holding steady: :machine isn’t reporting.', { machine: machine.name }));
        }
        const queueReason = await this.queue.unavailable(machine, 'scale');
        if (queueReason !== null) {
            return hold(ScalingReason.of('Holding steady: :reason', { reason: `${queueReason.replace(/\.+$/, '')}.` }));
        }
        const busy = await AppDeploys.busy(machine, appName);
        if (busy !== null) {
            return hold(busy.kind === 'rollback' ? ScalingReason.of('Holding steady: the app is rolling back.') : ScalingReason.of('Holding steady: the app is deploying.'));
        }
        if (await AppScaling.changing(machine, appName)) {
            return hold(ScalingReason.of('Holding steady: the last change is still being made.'));
        }

        const [last, changedAt] = await Autoscaler.lastChange(machine, appName);
        const since = changedAt === null ? Number.MAX_SAFE_INTEGER : at - changedAt;
        // Over its maximum goes down whatever memory said: fewer copies need none.
        if (from > setting.max) {
            return { action: 'down', from, to: setting.max, reason: ScalingReason.of('Above the maximum of :max.', { max: setting.max }), metrics: null };
        }
        const lastJob = last === null ? null : await last.related<DaemonJob | null>('job');
        if (lastJob !== null && lastJob.state !== 'succeeded' && (isRecord(lastJob.error) ? lastJob.error.phase ?? null : null) === 'memory'
            && at - (lastJob.finished_at ?? last!.created_at)!.getTimestamp() < 600) {
            return hold(ScalingReason.of('Holding steady: :machine said it hasn’t the memory for another copy.', { machine: machine.name }));
        }

        const keys = await AppScaling.containers(machine, appName);
        const groups = await Autoscaler.groups(machine, appName);
        if (from < setting.min) {
            return this.up(machine, appName, from, setting.min, keys, ScalingReason.of('Below the minimum of :min.', { min: setting.min }), null);
        }

        // Copies here that stopped are started again here, and copies elsewhere there.
        const stopped = Autoscaler.stopped(machine, await AppScaling.running(machine, appName), keys, changedAt);
        if (stopped !== null) return Autoscaler.restart(machine, appName, from, stopped);
        // A machine back from being lost gets copies only as far as CPU needs them.
        const cpuWanted = await Autoscaler.cpuWanted(machine, appName, setting, groups, from, at, changedAt);
        const repair = await this.nodeRepair(machine, appName, setting, cpuWanted);
        if (repair !== null) return repair;
        const seen = groups.reduce((sum, group) => sum + group[1].length, 0);
        if (seen < from) {
            return hold(from === 1
                ? ScalingReason.of('Holding steady: usage is missing for 1 of 1 copy.')
                : ScalingReason.of('Holding steady: usage is missing for :missing of :count copies.', { missing: from - seen, count: from }));
        }
        let fresh = 0;
        for (const [host, hostKeys] of groups) {
            fresh += hostKeys.length === 0 ? 0 : (await ServiceSample.query().where('machine_id', host.id).whereIn('service', hostKeys)
                .where('ts', '>=', at - Autoscaler.FRESH).distinct().pluck<string>('service')).length;
        }
        if (fresh < seen) {
            const missing = seen - fresh;

            return hold(seen === 1
                ? ScalingReason.of('Holding steady: no recent usage from 1 of 1 copy.')
                : ScalingReason.of('Holding steady: no recent usage from :missing of :count copies.', { missing, count: seen }));
        }

        const target = setting.cpuTarget;
        const cpu = await Autoscaler.utilization(machine, appName, groups, Math.max(at - Autoscaler.UP_WINDOW, changedAt ?? 0));
        const peak = await Autoscaler.peak(machine, appName, groups, Math.max(at - Autoscaler.DOWN_WINDOW, changedAt ?? 0));
        if (cpu === null || peak === null) return hold(ScalingReason.of('Holding steady: no usage reported yet.'));
        const metrics: Bag = { cpu, peak, target, copies: from };

        if (cpu > target * (1 + Autoscaler.TOLERANCE) && from < setting.max) {
            if (since < Autoscaler.UP_COOLDOWN) {
                return hold(ScalingReason.of('CPU is :cpu% a copy, over the :target% target, but the last change was under a minute ago.', { cpu, target }), metrics);
            }
            const wanted = Math.ceil((from * cpu) / target);
            const to = Math.min(setting.max, Math.max(from + 1, Math.min(wanted, from * 2, from + 4)));

            return this.up(machine, appName, from, to, keys, ScalingReason.of('CPU averaged :cpu% a copy over 2 minutes, over the :target% target.', { cpu, target }), metrics);
        }

        if (from > setting.min && (peak * from) / (from - 1) < target * (1 - Autoscaler.TOLERANCE)) {
            if (since < Autoscaler.DOWN_COOLDOWN) {
                return hold(ScalingReason.of('CPU peaked at :peak% a copy, so one fewer would do, but the last change was under :minutes minutes ago.', { peak, minutes: Math.trunc(Autoscaler.DOWN_COOLDOWN / 60) }), metrics);
            }
            // Every copy has to have reported in nearly every one of the ten minutes: a gap would hide a busy minute.
            const minutes: number[] = [];
            for (const [host, hostKeys] of groups) {
                if (hostKeys.length === 0) continue;
                const samples = await ServiceSample.query().where('machine_id', host.id).whereIn('service', hostKeys)
                    .where('ts', '>', at - Autoscaler.DOWN_WINDOW).whereNotNull('cpu').select('service', 'ts').get();
                const byService = new Map<string, Set<number>>();
                for (const sample of samples) {
                    const set = byService.get(sample.service) ?? new Set<number>();
                    set.add(Math.floor((at - Math.trunc(Number(sample.ts))) / 60));
                    byService.set(sample.service, set);
                }
                for (const set of byService.values()) minutes.push(set.size);
            }
            const wanted = Math.trunc(Autoscaler.DOWN_WINDOW / 60) - 1;
            if (minutes.length < seen || Math.min(...minutes) < wanted) {
                return hold(ScalingReason.of('Holding steady: usage doesn’t cover the last 10 minutes yet, so it can’t tell one fewer copy would do.'), metrics);
            }

            return { action: 'down', from, to: from - 1, reason: ScalingReason.of('CPU peaked at :peak% a copy over 10 minutes: one fewer stays under the :target% target.', { peak, target }), metrics };
        }

        return hold(cpu > target * (1 + Autoscaler.TOLERANCE)
            ? ScalingReason.of('CPU is :cpu% a copy, over the :target% target, but it’s at its maximum of :max.', { cpu, target, max: setting.max })
            : from <= setting.min && peak < target
                ? ScalingReason.of('CPU is :cpu% a copy, and it’s at its minimum of :min.', { cpu, min: setting.min })
                : ScalingReason.of('CPU is :cpu% a copy, near the :target% target.', { cpu, target }), metrics);
    }

    /**
     * The last change to the app's copies (a scale, or a deploy or rollback), and when it was
     * done. Cooldowns and usage count from then.
     */
    private static async lastChange(machine: Machine, appName: string): Promise<[AppScalingEvent | null, number | null]> {
        const last = await AppScalingEvent.query().with('job').where('machine_id', machine.id).where('service', appName)
            .whereIn('action', [...AppScalingEvent.CHANGES]).whereColumn('from_replicas', '!=', 'to_replicas').latest('id').first();
        let changedAt: number | null = null;
        if (last !== null) {
            const job = await last.related<DaemonJob | null>('job');
            changedAt = (job !== null && job.finished_at != null ? job.finished_at : last.created_at)?.getTimestamp() ?? null;
        }
        // Copies elsewhere move to a new version after it: those count too.
        const machines = [machine.id, ...(await AppNodes.rows(machine, appName)).map((row) => row.node_machine_id)];
        const deployedAt = timestampOf(await DaemonJob.query().whereIn('machine_id', machines).where('service', appName).whereIn('kind', [...DaemonJob.LONG_KINDS])
            .where('state', 'succeeded').max('finished_at'));
        if (deployedAt !== null) changedAt = Math.max(changedAt ?? 0, deployedAt);

        return [last, changedAt];
    }

    /** How many of the app's copies stopped: missing from a list of services the machine sent well after the last change was done. */
    private static stopped(machine: Machine, from: number, keys: string[], changedAt: number | null): number | null {
        const scanned = machine.inventory_scanned_at?.getTimestamp() ?? null;
        if (keys.length >= from || scanned === null || scanned - (changedAt ?? 0) < Autoscaler.SETTLE
            || (machine.inventory?.complete ?? false) !== true) {
            return null;
        }

        return from - keys.length;
    }

    /** Starts copies that stopped again, unless they keep stopping. */
    private static async restart(machine: Machine, appName: string, from: number, stopped: number): Promise<Decision> {
        const tries = await Autoscaler.restarts(machine, appName, null);
        if (tries >= Autoscaler.RESTARTS) {
            return {
                action: 'hold', from, to: from, metrics: null,
                reason: ScalingReason.of('Holding steady: copies stopped again after being started :count times in 30 minutes. Check the app’s logs.', { count: tries }),
            };
        }

        return {
            action: 'up', from: from - stopped, to: from, metrics: { restart: true },
            reason: stopped === 1
                ? ScalingReason.of('1 of the app’s copies stopped: starting one again.')
                : ScalingReason.of(':stopped of the app’s :count copies stopped: starting them again.', { stopped, count: from }),
        };
    }

    /**
     * Starts of stopped copies in the last half hour: on the app's own machine (`node` null),
     * or on `node`, where a scale up that put copies on it after they failed there counts too.
     */
    private static async restarts(machine: Machine, appName: string, node: number | null): Promise<number> {
        const events = await AppScalingEvent.query().where('machine_id', machine.id).where('service', appName).where('action', 'up')
            .where('created_at', '>=', now().subMinutes(30)).select('metrics').get();
        // (array) $metrics['retried'].
        const retried = (value: unknown): unknown[] => (value === undefined || value === null ? [] : Array.isArray(value) || isRecord(value) ? valuesOf(value) : [value]);

        return events.filter((e) => isRecord(e.metrics) && ((e.metrics.restart === true && (e.metrics.node ?? null) === node)
            || (node !== null && retried(e.metrics.retried).includes(node)))).length;
    }

    /**
     * Whether copies that failed on another machine aren't to be started there yet: a minute
     * after they failed, then 2, then 4, and not at all after RESTARTS starts in half an hour.
     * Every start the autoscaler makes there keeps to it.
     */
    static async waiting(entry: Machine, appName: string, row: AppRemote): Promise<boolean> {
        if (row.state !== 'failed') return false;
        const tries = await Autoscaler.restarts(entry, appName, row.node_machine_id);

        return tries >= Autoscaler.RESTARTS || now().getTimestamp() - (row.failed_at?.getTimestamp() ?? 0) < 60 * 2 ** tries;
    }

    /** For an app scaled by hand: copies that stopped are started again, the same way, here and on other machines. Null when nothing needs doing. */
    private async repair(machine: Machine, appName: string): Promise<Decision | null> {
        // Never back over a limit lowered since.
        const from = Math.min(await AppScaling.running(machine, appName), await AppScaling.most(machine));
        if ((from < 2 && (await AppNodes.rows(machine, appName)).length === 0) || (await AppScaling.stoppedByHand(machine, appName)) || (await AppScaling.changing(machine, appName))
            || !machine.isReporting() || (await AppScaling.unavailable(machine, appName, await AppDeploys.spec(machine, appName))) !== null
            || (await this.queue.unavailable(machine, 'scale')) !== null || (await AppDeploys.busy(machine, appName)) !== null || (await AppScaling.pending(machine, appName)) !== null) {
            return null;
        }
        if (from >= 2) {
            const [, changedAt] = await Autoscaler.lastChange(machine, appName);
            const stopped = Autoscaler.stopped(machine, from, await AppScaling.containers(machine, appName), changedAt);
            if (stopped !== null) return Autoscaler.restart(machine, appName, await AppScaling.total(machine, appName), stopped);
        }

        const setting = await AppScaling.setting(machine, appName);

        return this.nodeRepair(machine, appName, setting, setting.replicas);
    }

    /**
     * How many copies the app's CPU over the last two minutes asks for, within its minimum
     * and maximum: as many as run when there's no usage.
     */
    private static async cpuWanted(machine: Machine, appName: string, setting: ScalingSetting, groups: Group[], from: number, at: number, changedAt: number | null): Promise<number> {
        const cpu = await Autoscaler.utilization(machine, appName, groups, Math.max(at - Autoscaler.UP_WINDOW, changedAt ?? 0));
        const wanted = cpu === null ? from : Math.ceil((from * cpu) / setting.cpuTarget);

        return Math.max(setting.min, Math.min(setting.max, wanted));
    }

    /**
     * Copies on other machines that should run and don't, up to `wanted` copies in all (its
     * number by hand, or what its CPU needs on auto).
     *
     * - A machine marked lost that reports again gets its copies back, as many as the app is
     *   short of. When it isn't short, the copies still running there are stopped instead.
     * - Copies that failed on a machine still picked are started again, a minute after they
     *   failed, then 2, then 4.
     * - Copies that stopped on a machine that kept reporting (missing from a list of services
     *   it sent SETTLE after their last change) are started again there.
     *
     * Each machine RESTARTS times in half an hour at most, then it holds.
     */
    private async nodeRepair(entry: Machine, appName: string, setting: ScalingSetting, wanted: number): Promise<Decision | null> {
        const rows = await AppNodes.rows(entry, appName);
        if (rows.length === 0 || blank(config('daemon.multi_server_since'))) return null;
        const total = await AppScaling.total(entry, appName);
        wanted = Math.min(wanted, await AppScaling.most(entry));
        for (const row of rows) {
            const node = await row.related<Machine>('node');
            if (!setting.nodes.includes(node.id) || node.workspace_id !== entry.workspace_id || !node.isReporting() || !DaemonJobQueue.canRunElsewhere(node)) continue;
            if (['lost', 'failed'].includes(row.state)) {
                // Out of the proxy first, and only up to what the app wants.
                if (row.proxy_owed || row.job_id !== null) continue;
                const count = Math.min(row.state === 'lost' ? Math.trunc(row.replicas) : Math.trunc(row.target), wanted - total);
                if (count < 1 && row.state === 'lost' && (await this.queue.unavailable(node, 'scale')) === null) {
                    return {
                        action: 'down', from: total, to: total, metrics: { retire: true, node: node.id },
                        reason: ScalingReason.of(':machine is reporting again, but :app has the copies it needs: its copies there are stopped.', { machine: node.name, app: appName }),
                    };
                }
                if (count < 1 || (await this.queue.unavailable(node, 'deploy')) !== null) continue;
                if (row.state === 'lost') {
                    return this.restartOn(entry, appName, node, total, total + count, count,
                        ScalingReason.of(':machine is reporting again: starting its copies there again.', { machine: node.name }));
                }
                const tries = await Autoscaler.restarts(entry, appName, node.id);
                if (tries < Autoscaler.RESTARTS && now().getTimestamp() - (row.failed_at?.getTimestamp() ?? 0) < 60 * 2 ** tries) continue;

                return this.restartOn(entry, appName, node, total, total + count, count,
                    ScalingReason.of('Copies on :machine failed: starting them there again.', { machine: node.name }),
                    ScalingReason.of('Holding steady: copies on :machine failed again after being started :count times in 30 minutes. Check the failed jobs and the app’s logs there.', { machine: node.name, count: tries }));
            }
            if (row.state !== 'serving' || row.replicas < 1 || (await this.queue.unavailable(node, 'scale')) !== null) continue;
            const stopped = await Autoscaler.stoppedThere(row);
            if (stopped !== null) {
                return this.restartOn(entry, appName, node, total - stopped, total, Math.trunc(row.replicas), stopped === 1
                    ? ScalingReason.of('1 of the app’s copies on :machine stopped: starting it again.', { machine: node.name })
                    : ScalingReason.of(':stopped of the app’s :count copies on :machine stopped: starting them again.', { stopped, count: row.replicas, machine: node.name }));
            }
        }

        return null;
    }

    /** How many of a machine's copies stopped while it kept reporting. Null when none did, or its list is too early to tell. */
    private static async stoppedThere(row: AppRemote): Promise<number | null> {
        const node = await row.related<Machine>('node');
        const scanned = node.inventory_scanned_at?.getTimestamp() ?? null;
        if (scanned === null || (node.inventory?.complete ?? false) !== true) return null;
        const done = timestampOf(await DaemonJob.query().where('machine_id', node.id).where('service', row.service).where('state', 'succeeded').max('finished_at'));
        const changedAt = Math.max(row.updated_at?.getTimestamp() ?? 0, done ?? 0);
        if (scanned - changedAt < Autoscaler.SETTLE) return null;
        const running = (await AppScaling.containers(node, row.service)).length;

        return running < row.replicas ? Math.trunc(row.replicas) - running : null;
    }

    /** Starts copies on another machine again, unless it did RESTARTS times in half an hour already. */
    private async restartOn(entry: Machine, appName: string, node: Machine, from: number, to: number, copies: number, reason: ScalingReason, held: ScalingReason | null = null): Promise<Decision> {
        const tries = await Autoscaler.restarts(entry, appName, node.id);
        if (tries >= Autoscaler.RESTARTS) {
            return {
                action: 'hold', from, to: from, metrics: null,
                reason: held ?? ScalingReason.of('Holding steady: copies on :machine stopped again after being started :count times in 30 minutes. Check the app’s logs there.', { machine: node.name, count: tries }),
            };
        }

        return { action: 'up', from, to, metrics: { restart: true, node: node.id, copies }, reason };
    }

    /**
     * Why it shouldn't try another scale up yet: the last ones failed. It waits 2 minutes
     * after one failure and 4 after two, and after FAILED_UPS in a row within half an hour it
     * holds until they age out.
     */
    private static async failingUps(machine: Machine, appName: string, at: number): Promise<ScalingReason | null> {
        let failed = 0;
        let lastAt: number | null = null;
        // A deploy or rollback since, or the settings saved again, starts the count over.
        const saved = await AppScalingEvent.query().where('machine_id', machine.id).where('service', appName).where('action', 'manual').max('id');
        const deployed = await DaemonJob.query().where('machine_id', machine.id).where('service', appName).whereIn('kind', [...DaemonJob.LONG_KINDS])
            .where('state', 'succeeded').max('finished_at');
        const halfHour = now().subMinutes(30);
        const deployedAt = deployed === null || deployed === undefined ? null : Carbon.parse(deployed as string);
        const since = deployedAt === null || deployedAt.lt(halfHour) ? halfHour : deployedAt;
        const ups = await AppScalingEvent.query().with('job').where('machine_id', machine.id).where('service', appName)
            .where('action', 'up').where('created_at', '>=', since).when(saved !== null && saved !== undefined, (query) => query.where('id', '>', saved))
            .latest('id').limit(Autoscaler.FAILED_UPS).get();
        // Copies started on other machines can fail after the job that started them succeeded.
        const elsewhere = (await AppNodes.rows(machine, appName)).filter((row) => row.state === 'failed').map((row) => row.failed_at).filter((when): when is Carbon => when != null);
        let until: number | null = null;
        for (const event of ups) {
            const eventAt = event.created_at?.getTimestamp() ?? 0;
            const failedSince = elsewhere.filter((when) => when.getTimestamp() >= eventAt && (until === null || when.getTimestamp() < until))
                .reduce<Carbon | null>((most, when) => (most === null || when.getTimestamp() > most.getTimestamp() ? when : most), null);
            until = eventAt;
            const job = await event.related<DaemonJob | null>('job');
            if (job !== null && ['failed', 'timed_out', 'refused', 'cancelled'].includes(job.state)) {
                lastAt ??= (job.finished_at ?? event.created_at)?.getTimestamp() ?? null;
            } else if (failedSince !== null) {
                lastAt ??= failedSince.getTimestamp();
            } else {
                break;
            }
            failed++;
        }
        if (failed >= Autoscaler.FAILED_UPS) {
            return ScalingReason.of('Holding steady: the last :count scale-ups failed within 30 minutes. Check the failed jobs and the app’s logs.', { count: failed });
        }
        const wait = failed === 0 ? 0 : 120 * 2 ** (failed - 1);
        if (lastAt !== null && at - lastAt < wait) {
            return ScalingReason.of('Holding steady: the last scale-up failed, so it waits :minutes minutes before trying again.', { minutes: Math.trunc(wait / 60) });
        }

        return null;
    }

    /** A scale up to `to`, as far as the machine's memory goes. */
    private async up(machine: Machine, appName: string, from: number, to: number, keys: string[], reason: ScalingReason, metrics: Bag | null): Promise<Decision> {
        const failing = await Autoscaler.failingUps(machine, appName, now().getTimestamp());
        if (failing !== null) return { action: 'hold', from, to: from, reason: reason.andThen(failing), metrics };
        // Free memory is counted once copies start: one app's copies at a time on a machine.
        const other = (await DaemonJob.query().where('machine_id', machine.id).where('kind', 'scale').where('service', '!=', appName)
            .whereIn('state', ['queued', 'running']).where('created_at', '>=', now().subMinutes(30)).get())
            .find((job) => !job.isStale()) ?? null;
        if (other !== null) {
            return { action: 'hold', from, to: from, reason: reason.andThen('Holding steady: :app is being scaled on :machine.', { app: other.service ?? '', machine: machine.name }), metrics };
        }
        // Over several machines, as far as their memory goes together.
        const spread = (await AppScaling.setting(machine, appName)).nodes.length > 0 || (await AppNodes.rows(machine, appName)).length > 0;
        const plan = spread ? await AppScaling.plan(machine, appName, to, true) : null;
        const fits = plan !== null ? Math.max(0, plan.total - from) : AppScaling.fits(machine, appName, keys);
        if (plan !== null && fits === 0 && plan.waiting.length > 0) {
            return { action: 'hold', from, to: from, reason: reason.andThen('Holding steady: copies on :machine failed, so it waits before starting more there.', { machine: plan.waiting[0] }), metrics };
        }
        if (spread && fits === 0) {
            return { action: 'hold', from, to: from, reason: reason.andThen('Holding steady: none of its machines has the memory for another copy.'), metrics };
        }
        let why = reason;
        if (fits !== null && to - from > fits) {
            if (fits === 0) {
                return { action: 'hold', from, to: from, reason: reason.andThen('Holding steady: :machine hasn’t the memory for another copy (about :mb MB).', { machine: machine.name, mb: Math.trunc(AppScaling.perCopyMb(machine, appName, keys)) }), metrics };
            }
            why = why.andThen('Only :count more fit in :machine’s memory.', { count: fits, machine: machine.name });
            to = from + fits;
        }

        return { action: 'up', from, to, reason: why, metrics };
    }

    /** Decides for every app with auto-scaling on, and acts. */
    async run(): Promise<{ up: number; down: number; held: number }> {
        const counts = { up: 0, down: 0, held: 0 };
        // No daemon release runs copies yet: nothing to read.
        if (blank(config('daemon.scaling_since'))) return counts;
        // Copies on machines that stopped reporting stop being sent requests.
        try {
            await AppNodes.make().checkNodes();
        } catch (e) {
            report(e);
        }
        // Only the app settings of every machine, to find the few with a scaled app; only those are loaded whole.
        const auto = new Map<number, string[]>();
        await Machine.query().whereNotNull('app_settings').select('id', 'app_settings').orderBy('id').chunk(500, (machines) => {
            for (const machine of machines) {
                // One machine's odd settings never stop the others.
                let apps: string[] = [];
                try {
                    const settings = machine.app_settings as unknown;
                    apps = Object.entries(isRecord(settings) ? settings : Array.isArray(settings) ? { ...settings } : {})
                        .filter(([, s]) => isRecord(s) && isRecord(s.scaling) && ['auto', 'manual'].includes(s.scaling.mode as string))
                        .map(([name]) => name);
                } catch (e) {
                    report(e);
                    apps = [];
                }
                if (apps.length > 0) auto.set(machine.id, apps);
            }
        });
        const ids = [...auto.keys()];
        for (let i = 0; i < ids.length; i += 100) {
            for (const machine of await Machine.query().whereKey(ids.slice(i, i + 100)).with('workspace').get()) {
                for (const appName of auto.get(machine.id) ?? []) {
                    const lock = AppScaling.lock(machine, appName);
                    // Someone is saving its scaling now: next minute.
                    if (!(await lock.get())) continue;
                    try {
                        // As saved now: a save may have changed it since the machine was read.
                        await machine.refresh();
                        await this.runOne(machine, appName, counts);
                    } catch (e) {
                        // One app's trouble never stops the others.
                        report(e);
                    } finally {
                        await lock.release();
                    }
                }
            }
        }

        return counts;
    }

    /**
     * Whether the app went from its machine without a removal the panel saw: a complete list
     * of services, sent while the machine reports and well after the last change, has no
     * container of it at all, and nothing is deploying it.
     */
    static async vanished(machine: Machine, appName: string): Promise<boolean> {
        const scanned = machine.inventory_scanned_at;
        if (scanned == null || (machine.inventory?.complete ?? false) !== true || !machine.isReporting()
            || scanned.lt(now().subMinutes(10)) || (await AppDeploys.busy(machine, appName)) !== null) {
            return false;
        }
        for (const service of valuesOf(machine.inventory?.services ?? [])) {
            if (isRecord(service) && (AppReleases.parse(typeof service.name === 'string' ? service.name : null)?.app ?? null) === appName) return false;
        }
        const [, changedAt] = await Autoscaler.lastChange(machine, appName);

        return scanned.getTimestamp() - (changedAt ?? 0) >= Autoscaler.SETTLE;
    }

    private async runOne(machine: Machine, appName: string, counts: { up: number; down: number; held: number }): Promise<void> {
        if (await Autoscaler.vanished(machine, appName)) {
            await this.scaling.vanished(machine, appName);
            counts.held++;
            return;
        }
        const decision = await this.decide(machine, appName);
        if (decision === null) return;
        if (!['up', 'down'].includes(decision.action)) {
            await AppScaling.record(machine, appName, decision.action, decision.from, decision.to, decision.reason, decision.metrics);
            counts.held++;
            return;
        }
        const setting = await AppScaling.setting(machine, appName);
        const user = setting.userId === null ? null : await User.query().find(setting.userId);
        const workspace = await machine.related<Workspace>('workspace');
        if (user === null || !(await workspace.members().whereKey(user.id).exists()) || !(await Gate.forUser(user).allows('manageMachines', workspace))) {
            await AppScaling.record(machine, appName, 'refused', decision.from, decision.from,
                setting.mode === 'auto'
                    ? ScalingReason.of('Whoever turned on auto-scaling can no longer manage machines. Turn it on again as someone who can.')
                    : ScalingReason.of('Whoever set this app’s copies can no longer manage machines, so stopped copies aren’t started again. Set them again as someone who can.'), decision.metrics);
            counts.held++;
            return;
        }
        const metrics = decision.metrics ?? {};
        try {
            if (metrics.retire === true && Number.isInteger(metrics.node)) {
                await AppNodes.make().retireLost(machine, appName, await Machine.query().findOrFail(metrics.node), user);
                await AppScaling.record(machine, appName, 'down', decision.from, decision.to, decision.reason, decision.metrics);
            } else if (metrics.restart === true && Number.isInteger(metrics.node)) {
                const node = await Machine.query().findOrFail(metrics.node);
                const job = await AppNodes.make().restartThere(machine, appName, node, Math.trunc(Number(metrics.copies ?? 1)), user);
                await AppScaling.record(machine, appName, 'up', decision.from, decision.to, decision.reason, decision.metrics, job);
            } else if (metrics.restart === true) {
                await this.scaling.restartHere(machine, appName, decision.from, decision.to, user, decision.reason, decision.metrics);
            } else {
                await this.scaling.scale(machine, appName, decision.from, decision.to, user, decision.action, decision.reason, decision.metrics, true);
            }
            counts[decision.action as 'up' | 'down']++;
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            await AppScaling.record(machine, appName, 'refused', decision.from, decision.from, e.message, decision.metrics);
            counts.held++;
        }
    }
}
