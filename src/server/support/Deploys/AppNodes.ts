/**
 * App\Support\Deploys\AppNodes (app/Support/Deploys/AppNodes.php): an app's copies on other
 * machines of its project. The app's own machine (the "entry") keeps its domains and its
 * proxy; copies elsewhere run as a release without domains (`elsewhere`), on 127.0.0.1 ports
 * their machine offers on the project's WireGuard network (`expose`), and the entry's proxy
 * is told those addresses (`upstreams`).
 *
 * Every change is a few daemon jobs in order, so nothing is ever sent requests before it
 * answers, or stopped while it's still sent any. Each row's `state` is the step it's on and
 * `job_id` the job it waits for; jobFinished() and networkFinished() move it on. A machine
 * that stops reporting is taken out of the proxy (checkNodes()).
 *
 * PHP's static `$holding` (app locks this process holds) and `$remembered` (rows read once
 * while deciding) are per async context here (AsyncLocalStorage).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { auth } from '@/server/auth';
import { Cache, LockTimeoutException } from '@/server/laravel/cache';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { __ } from '@/server/laravel/translator';
import { blank } from '@/server/laravel/validation/support';
import { report } from '@/server/log';
import { AppRemote } from '@/server/models/AppRemote';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import type { ProjectMachine } from '@/server/models/ProjectMachine';
import { ProjectNode } from '@/server/models/ProjectNode';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { NotPortedError } from '@/server/models/hooks/notPorted';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import type { ProjectNetwork } from '@/server/support/Projects/ProjectNetwork';
import type { AppLoadBalancing } from './LoadBalancing/AppLoadBalancing';
import { AppDeploys } from './AppDeploys';
import { AppReleases } from './AppReleases';
import { AppScaling, asPhpArray } from './AppScaling';
import { ScalingReason } from './ScalingReason';

type Bag = Record<string, unknown>;
type AppSettings = Record<string, unknown>;

export interface LiveRelease {
    id: string;
    commit: string;
    spec: Bag;
}

function isRecord(value: unknown): value is Bag {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A PHP array's values, list or map. */
const valuesOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : []);

/** array_map('intval', ...) of a decoded JSON list. */
const ints = (value: unknown): number[] => valuesOf(value).map((v) => Math.trunc(Number(v)) || 0);

/** `$left !== $nodes` for a list made by array_values(): same keys 0..n-1 in order, same values. */
function sameList(left: unknown[], nodes: unknown[] | Record<string, unknown>): boolean {
    const entries = Object.entries(nodes);
    return entries.length === left.length && entries.every(([key, value], i) => key === String(i) && value === left[i]);
}

/** mb_substr($s, 0, $length). */
const mbCut = (s: string, length: number): string => Array.from(s).slice(0, length).join('');

/** App locks this async context holds (PHP's static $holding). */
// One per process (globalThis), so every route bundle's copy of this module shares it.
const holding = ((globalThis as unknown as Record<symbol, unknown>)[Symbol.for('serveros.appNodes.holding')] ??= new AsyncLocalStorage<Set<string>>()) as AsyncLocalStorage<Set<string>>;

/** Rows read while remembering() (PHP's static $remembered). */
const remembered = ((globalThis as unknown as Record<symbol, unknown>)[Symbol.for('serveros.appNodes.remembered')] ??= new AsyncLocalStorage<Map<string, Promise<AppRemote[]>>>()) as AsyncLocalStorage<Map<string, Promise<AppRemote[]>>>;

const entryOf = (row: AppRemote): Promise<Machine> => row.related<Machine>('machine');
const nodeOf = (row: AppRemote): Promise<Machine> => row.related<Machine>('node');

async function ownerOf(machine: Machine): Promise<User | null> {
    const workspace = await machine.related<Workspace | null>('workspace');

    return workspace === null ? null : await workspace.related<User | null>('owner');
}

/** Groups rows by entry and app, in the order they come. */
function byApp(rows: AppRemote[]): AppRemote[][] {
    const groups = new Map<string, AppRemote[]>();
    for (const row of rows) {
        const key = `${row.machine_id}|${row.service}`;
        groups.set(key, [...(groups.get(key) ?? []), row]);
    }

    return [...groups.values()];
}

export class AppNodes {
    static readonly phpClass = 'App\\Support\\Deploys\\AppNodes';

    static readonly TRIGGER = 'scale-node';

    /** How long a machine may go quiet before its copies stop being sent requests. */
    static readonly LOST_AFTER = 120;

    /** How long copies wait for the ones replacing them before they're kept after all. */
    static readonly REPLACE_WITHIN = 1800;

    /** When the panel itself is late hearing from machines: no machine's report got through in this long (panelLate()). */
    static readonly INGEST_QUIET = 60;

    /** How long the minute's checks may go without running before the gap counts as one in reports too: two runs missed, at least. */
    static readonly CHECKS_QUIET = 150;

    /** Job kinds that change what runs of an app on a machine. */
    private static readonly GUARDED = ['deploy', 'release', 'rollback', 'scale', 'retire', 'upstreams', 'service_action', 'service_remove', 'service_repair', 'image_update', 'adopt'];

    /** Seconds a step waits for another one of the same app to let go. */
    static lockWait = 30;

    /** Seconds the gateway waits for it before the step goes to the queue. */
    static readonly INGEST_WAIT = 2;

    constructor(private readonly injectedQueue: DaemonJobQueue | null = null) {}

    /** app(AppNodes::class). */
    static make(): AppNodes {
        return app.make<AppNodes>(AppNodes.phpClass, () => new AppNodes());
    }

    /** app(AppLoadBalancing::class), loaded when first used (it imports this module). */
    static async loadBalancing(): Promise<AppLoadBalancing> {
        const { AppLoadBalancing } = await import('./LoadBalancing/AppLoadBalancing');

        return AppLoadBalancing.make();
    }

    /** app(ProjectNetwork::class). */
    static async network(): Promise<ProjectNetwork> {
        const { ProjectNetwork } = await import('@/server/support/Projects/ProjectNetwork');

        return ProjectNetwork.make();
    }

    private get queue(): DaemonJobQueue {
        return this.injectedQueue ?? DaemonJobQueue.make();
    }

    /**
     * Runs `work` holding the lock on the app's copies elsewhere, so two steps never move the
     * same rows at once. It's held again freely by what runs inside it.
     *
     * @throws LockTimeoutException
     */
    static async locked<T>(entry: Machine, appName: string, work: () => Promise<T>, wait: number | null = null): Promise<T> {
        const key = `app-nodes:${entry.id}:${appName}`;
        const held = holding.getStore();
        if (held?.has(key)) return work();
        const lock = Cache.lock(key, 120);
        await lock.block(wait ?? AppNodes.lockWait);
        try {
            return await holding.run(new Set([...(held ?? []), key]), work);
        } finally {
            await lock.release();
        }
    }

    /**
     * Why a job sent to `machine` by anything but this class can't go: it would change copies
     * of another machine's app, which only that app keeps in step. Null when it can.
     */
    static async copyRefusal(machine: Machine, kind: string, job: Bag, service: string | null): Promise<string | null> {
        if (!AppNodes.GUARDED.includes(kind) || blank(config('daemon.multi_server_since'))) return null;
        const name = service ?? (typeof job.service === 'string' ? job.service : null);
        if (name === null || name === '') return null;
        // A service key (a container) names its app through the container's name.
        let appName: string | null = name;
        for (const listed of valuesOf(machine.inventory?.services ?? [])) {
            if (isRecord(listed) && (listed.key ?? null) === name) {
                appName = AppReleases.parse(typeof listed.name === 'string' ? listed.name : null)?.app ?? null;
                break;
            }
        }
        const row = appName === null ? null : await AppRemote.query().where('node_machine_id', machine.id).where('service', appName).with('machine').first();
        if (row === null) return null;
        const entry = await entryOf(row);

        return __(':app on :machine is a copy of :app on :entry, which keeps it in step. Change it on :entry, or take it off :machine on that app’s Scaling tab.', {
            app: appName as string,
            machine: machine.name,
            entry: entry.name,
        });
    }

    /**
     * The app whose copies `appName` on `machine` are, for its page: which machine runs it.
     * Null when it's an app of its own there.
     */
    static async copyOf(machine: Machine, appName: string): Promise<{ app: string; machineId: number; machine: string } | null> {
        if (blank(config('daemon.multi_server_since'))) return null;
        const row = await AppRemote.query().where('node_machine_id', machine.id).where('service', appName).with('machine').first();
        const entry = row === null ? null : await row.related<Machine | null>('machine');

        return entry === null ? null : { app: appName, machineId: entry.id, machine: entry.name };
    }

    /** The project the app belongs to on its machine, which its copies elsewhere share a network with. */
    static async project(entry: Machine, appName: string): Promise<Project | null> {
        const node = await ProjectNode.query().where('machine_id', entry.id).where('name', appName).with('project').first();

        return node === null ? null : await node.related<Project | null>('project');
    }

    /** Machines the app's copies can run on besides its own: the project's other machines whose network is up, in its workspace. */
    static async candidates(entry: Machine, appName: string): Promise<Machine[]> {
        const project = await AppNodes.project(entry, appName);
        if (project === null) return [];
        const members = (await project.members().where('state', 'up').where('machine_id', '!=', entry.id).with('machine').get()) as ProjectMachine[];
        const machines: Machine[] = [];
        for (const member of members) {
            const machine = await member.related<Machine | null>('machine');
            if (machine !== null && machine.workspace_id === entry.workspace_id) machines.push(machine);
        }

        return machines;
    }

    static async rows(entry: Machine, appName: string): Promise<AppRemote[]> {
        const read = () => AppRemote.query().where('machine_id', entry.id).where('service', appName).with('node').orderBy('id').get();
        const store = remembered.getStore();
        if (store === undefined) return read();
        const key = `${entry.id}|${appName}`;
        let rows = store.get(key);
        if (rows === undefined) {
            rows = read();
            store.set(key, rows);
        }

        return rows;
    }

    /** Runs `read` with each app's rows read once, for work that only reads them (the autoscaler deciding). */
    static async remembering<T>(read: () => Promise<T>): Promise<T> {
        return remembered.run(remembered.getStore() ?? new Map(), read);
    }

    /** Copies running on other machines. */
    static async replicas(entry: Machine, appName: string): Promise<number> {
        return (await AppNodes.rows(entry, appName)).filter((row) => !['failed', 'lost'].includes(row.state)).reduce((sum, row) => sum + Math.trunc(Number(row.replicas) || 0), 0);
    }

    /** A step under way for the app on another machine. */
    static async busy(entry: Machine, appName: string): Promise<boolean> {
        return (await AppNodes.rows(entry, appName)).some((row) => row.busy());
    }

    /** What the entry's proxy should send to now: every copy elsewhere that serves, at its machine's address on the app's project network. */
    static async remoteList(entry: Machine, appName: string): Promise<string[]> {
        const rows = await AppNodes.rows(entry, appName);
        const project = rows.length === 0 ? null : await AppNodes.project(entry, appName);
        const addresses = new Map<number, string>();
        if (project !== null) {
            for (const member of (await project.members().get()) as ProjectMachine[]) {
                addresses.set(member.machine_id, await member.setRelation('project', project).address());
            }
        }
        const remote: string[] = [];
        for (const row of rows) {
            const address = addresses.get(row.node_machine_id);
            for (const port of address === undefined ? [] : row.serving()) remote.push(`${address}:${port}`);
        }

        return remote;
    }

    /** Whether the list a job sent is what the entry's proxy should send to now. */
    private static async sentNow(job: DaemonJob, entry: Machine, appName: string): Promise<boolean> {
        const spec = isRecord(job.command) && isRecord(job.command.job) ? job.command.job : {};
        const sent = valuesOf(spec.remote).filter((v): v is string => typeof v === 'string').sort();
        const current = (await AppNodes.remoteList(entry, appName)).sort();

        return sent.length === current.length && sent.every((v, i) => v === current[i]);
    }

    /** Ports the project network offers on a machine for app copies there. */
    static async exposedOn(projectId: number, nodeId: number): Promise<number[]> {
        const apps = await ProjectNode.query().where('project_id', projectId).select('machine_id', 'name').get();
        const ports: number[] = [];
        for (const row of await AppRemote.query().where('node_machine_id', nodeId).get()) {
            if (!apps.some((node) => node.machine_id === row.machine_id && node.name === row.service)) continue;
            ports.push(...ints(row.ports ?? []), ...ints(row.pending_ports ?? []), ...ints(row.old_ports ?? []));
        }

        return [...new Set(ports)];
    }

    /**
     * Moves the app's copies on `node` to `target`, starting from what runs there now.
     *
     * @throws RuntimeException when the first job can't be sent
     */
    async setTarget(entry: Machine, appName: string, node: Machine, target: number, user: User): Promise<DaemonJob | null> {
        try {
            return await AppNodes.locked(entry, appName, () => this.setTargetNow(entry, appName, node, target, user), 10);
        } catch (e) {
            if (!(e instanceof LockTimeoutException)) throw e;
            throw new RuntimeException(ScalingReason.of(':app’s copies on :machine are still changing.', { app: appName, machine: node.name }).translated());
        }
    }

    private async setTargetNow(entry: Machine, appName: string, node: Machine, target: number, user: User): Promise<DaemonJob | null> {
        if (node.workspace_id !== entry.workspace_id) {
            throw new RuntimeException(ScalingReason.of(':machine is in another workspace.', { machine: node.name }).translated());
        }
        const row = await AppRemote.query().firstOrNew({ machine_id: entry.id, service: appName, node_machine_id: node.id });
        const have = row.exists && !['failed', 'lost'].includes(row.state) ? Math.trunc(Number(row.replicas)) : 0;
        if (row.exists && row.busy()) {
            throw new RuntimeException(ScalingReason.of(':app’s copies on :machine are still changing.', { app: appName, machine: node.name }).translated());
        }
        // Copies that failed or were lost may still be in the proxy's list: new ones there would be sent requests before they answer.
        if (row.exists && ['failed', 'lost'].includes(row.state) && (row.proxy_owed || row.job_id !== null)) {
            throw new RuntimeException(ScalingReason.of(':app’s copies on :machine are still being taken out of its proxy. Try again in a moment.', { app: appName, machine: node.name }).translated());
        }
        if (target === have) return null;
        if (target > have) {
            const live = await AppNodes.liveRelease(entry, appName);
            if (live === null) throw new RuntimeException(ScalingReason.of(':app has no deploy to copy.', { app: appName }).translated());
            let job: DaemonJob;
            let state: string;
            if (have > 0 && row.release_id === live.id) {
                const sharedStorage = (await AppScaling.setting(entry, appName)).sharedStorage;
                const cmd: Bag = { type: 'scale', service: appName, replicas: target, drain_secs: AppScaling.DRAIN_SECS, elsewhere: true };
                if (sharedStorage) cmd.shared_storage = true;
                job = await this.send(node, user, 'scale', cmd, appName);
                state = 'starting';
            } else {
                // A different version there: the new one starts beside it, and the old one goes once the entry has moved over.
                job = await this.deploy(live, appName, node, target, have > 0, user);
                state = have > 0 ? 'rolling' : 'starting';
            }
            await row.forceFill({ state, target, job_id: job.id, release_id: live.id, error: null }).save();

            return job;
        }

        // Fewer: the entry stops sending to them first.
        const before = { state: row.state, target: row.target, ports: row.ports };
        await row.forceFill({
            state: target === 0 ? 'removing' : 'draining',
            target,
            ports: row.serving().slice(0, target),
            error: null,
        }).save();
        try {
            return await this.pushUpstreams(entry, appName, user, [row.id]);
        } catch (e) {
            if (e instanceof RuntimeException) await row.forceFill(before).save();
            throw e;
        }
    }

    /**
     * Tells the entry's proxy where every copy elsewhere is. Rows listed in `waiting` take
     * their next step once it's done. One list is on its way at a time.
     *
     * @throws RuntimeException when the list can't be sent
     */
    async pushUpstreams(entry: Machine, appName: string, user: User, waiting: number[] = []): Promise<DaemonJob> {
        try {
            return await Cache.lock(`app-upstreams:${entry.id}:${appName}`, 30).block(10, async () => {
                const active = await AppNodes.pushing(entry, appName);
                if (active !== null) {
                    await AppRemote.query().whereIn('id', waiting).update({ job_id: null, proxy_owed: true });

                    return active;
                }
                const job = await this.send(entry, user, 'upstreams', { type: 'upstreams', service: appName, remote: await AppNodes.remoteList(entry, appName) }, appName);
                await AppNodes.listed(entry);
                // Rows that were waiting for a list go with this one. A failed machine's copies stop once it's applied.
                const owed = AppRemote.query().where('machine_id', entry.id).where('service', appName)
                    .where((query) => query.whereIn('id', waiting).orWhere((inner) => inner.where('proxy_owed', true).whereNull('job_id')));
                await owed.clone().where('state', 'failed').update({ state: 'evicting' });
                await owed.update({ job_id: job.id, proxy_owed: false });

                return job;
            });
        } catch (e) {
            if (!(e instanceof LockTimeoutException)) throw e;
            throw new RuntimeException(ScalingReason.of(':app’s proxy on :machine is being changed. Try again in a moment.', { app: appName, machine: entry.name }).translated());
        }
    }

    /** Notes that the entry was sent a list, so retryOwed() checks it for a day, rows or not. */
    private static async listed(entry: Machine): Promise<void> {
        const since = now().subDay().getTimestamp();
        const ids: Record<string, number> = {};
        const all: Record<string, number> = { ...(await AppNodes.listedAt()), [entry.id]: now().getTimestamp() };
        for (const [id, at] of Object.entries(all)) {
            if (at >= since) ids[id] = at;
        }
        await Cache.put('app-nodes:listed', ids, 86400);
    }

    /** When each entry was last sent a list. */
    private static async listedAt(): Promise<Record<string, number>> {
        const ids = await Cache.get('app-nodes:listed');
        if (!isRecord(ids) && !Array.isArray(ids)) return {};

        return Object.fromEntries(Object.entries(ids as Bag).filter(([, at]) => Number.isInteger(at))) as Record<string, number>;
    }

    /** Entries sent a list in the last day. */
    private static async listedEntries(): Promise<number[]> {
        const since = now().subDay().getTimestamp();

        return Object.entries(await AppNodes.listedAt()).filter(([, at]) => at >= since).map(([id]) => Number(id));
    }

    /** The list of copies on its way to the entry's proxy, if one is. */
    static async pushing(entry: Machine, appName: string): Promise<DaemonJob | null> {
        const jobs = await DaemonJob.query().where('machine_id', entry.id).where('service', appName).where('kind', 'upstreams')
            .whereIn('state', ['queued', 'running']).where('created_at', '>=', now().subMinutes(30)).latest().get();

        return jobs.find((job) => !job.isStale()) ?? null;
    }

    /** After the entry deploys or rolls back: the copies elsewhere follow, each machine without a gap. */
    async roll(entry: Machine, appName: string, user: User): Promise<void> {
        await AppNodes.locked(entry, appName, async () => {
            for (const row of await AppNodes.rows(entry, appName)) {
                await this.follow(row, user);
            }
        });
    }

    /**
     * Starts moving a machine's copies to the entry's live release, when they're on another.
     * Copies of an app that's no longer safe to copy are taken away instead; so are copies on a
     * machine that's in another workspace now, which is never sent the app.
     */
    private async follow(row: AppRemote, user: User): Promise<void> {
        const entry = await entryOf(row);
        const node = await nodeOf(row);
        if (node.workspace_id !== entry.workspace_id) {
            await this.drop(row, user);
            return;
        }
        if (row.state !== 'serving' || row.replicas < 1) return;
        const live = await AppNodes.liveRelease(entry, row.service);
        if (live === null) {
            await this.unfollowable(row, user);
            return;
        }
        if (row.release_id === live.id) return;
        const unsafe = await AppScaling.unsafeReason(entry, row.service, live.spec);
        if (unsafe !== null) {
            const total = await AppScaling.total(entry, row.service);
            try {
                await this.setTarget(entry, row.service, node, 0, user);
                await AppScaling.record(entry, row.service, 'down', total, total - Math.trunc(row.replicas), ScalingReason.of('Copies on :machine are stopped rather than updated.', { machine: node.name }).andThen(unsafe));
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                await this.fail(row, e.message, user);
            }

            return;
        }
        try {
            const job = await this.deploy(live, row.service, node, Math.trunc(row.replicas), true, user);
            await row.forceFill({ state: 'rolling', job_id: job.id, target: row.replicas, release_id: live.id, error: null }).save();
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            await this.fail(row, e.message, user);
        }
    }

    /** The app rolled back to a release that can't be found among its deploys: its copies are taken away, and the log says so. */
    private async unfollowable(row: AppRemote, user: User): Promise<void> {
        const entry = await entryOf(row);
        const rollback = await AppNodes.liveJob(entry, row.service);
        if (rollback === null || rollback.kind !== 'rollback' || rollback.id === row.release_id) return;
        const total = await AppScaling.total(entry, row.service);
        const node = await nodeOf(row);
        try {
            await this.setTarget(entry, row.service, node, 0, user);
            await AppScaling.record(entry, row.service, 'down', total, total - Math.trunc(row.replicas),
                ScalingReason.of('Copies on :machine are stopped: the release :app rolled back to can’t be found, so they can’t follow it.', { machine: node.name, app: row.service }));
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            await this.fail(row, e.message, user);
        }
    }

    /** Forgets a machine's copies without sending it anything: the entry's proxy stops sending to them. */
    private async drop(row: AppRemote, user: User): Promise<void> {
        const entry = await entryOf(row);
        const appName = row.service;
        await row.delete();
        try {
            await this.pushUpstreams(entry, appName, user);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            report(e);
        }
    }

    /**
     * A daemon job of a step finished: the rows waiting on it move on, each app's under its
     * lock. The gateway calls this as it takes the job's answer, so it waits only INGEST_WAIT
     * for the lock; an app whose lock is held then goes to the queue (FinishAppCopiesStep).
     */
    async jobFinished(job: DaemonJob): Promise<void> {
        const machine = await job.related<Machine>('machine');
        const apps = new Map<string, [Machine, string]>();
        const spec = isRecord(job.command) && isRecord(job.command.job) ? job.command.job : {};
        // Edge/multi-entry upstreams jobs are owned by load balancing, never
        // entry-proxy replay: they only let an old version waiting on them go.
        if (job.kind === 'upstreams' && spec.edge === true) {
            await this.proxiesFinished(job);

            return;
        }
        // The app's own machine runs other ports now: edge proxies and load
        // balancers that send to its copies directly follow, rows or not.
        if (['deploy', 'rollback', 'scale'].includes(job.kind) && job.state === 'succeeded' && typeof job.service === 'string' && !spec.elsewhere) {
            const owner = await AppNodes.userFor(job);
            if (owner !== null) await (await AppNodes.loadBalancing()).syncIfActive(machine, job.service, owner);
        }
        // The app's own machine deployed, rolled back, or took a list.
        if (['deploy', 'rollback', 'upstreams'].includes(job.kind) && typeof job.service === 'string' && !spec.elsewhere
            && (job.kind === 'upstreams' || (await AppRemote.query().where('machine_id', job.machine_id).where('service', job.service).exists()))) {
            apps.set(`${job.machine_id}|${job.service}`, [machine, job.service]);
        }
        for (const row of await AppRemote.query().where('job_id', job.id).with('machine').get()) {
            const key = `${row.machine_id}|${row.service}`;
            if (!apps.has(key)) apps.set(key, [await entryOf(row), row.service]);
        }
        if (apps.size === 0 || (await AppNodes.userFor(job)) === null) return;
        for (const [entry, appName] of apps.values()) {
            try {
                await AppNodes.locked(entry, appName, () => this.jobFinishedNow(job, entry, appName), Math.min(AppNodes.INGEST_WAIT, AppNodes.lockWait));
            } catch (e) {
                if (!(e instanceof LockTimeoutException)) throw e;
                const { FinishAppCopiesStep } = await import('@/server/jobs/FinishAppCopiesStep');
                await FinishAppCopiesStep.dispatch(job.id, entry.id, appName);
            }
        }
    }

    /**
     * jobFinished() for one app, waiting for its lock as long as any step does. One that
     * can't be had in time is left to checkNodes(), which finds the step stuck.
     */
    async jobFinishedFor(job: DaemonJob, entry: Machine, appName: string): Promise<void> {
        try {
            await AppNodes.locked(entry, appName, () => this.jobFinishedNow(job, entry, appName));
        } catch (e) {
            if (!(e instanceof LockTimeoutException)) throw e;
            report(e);
        }
    }

    private static async userFor(job: DaemonJob): Promise<User | null> {
        return (await job.related<User | null>('user')) ?? (await ownerOf(await job.related<Machine>('machine')));
    }

    private async jobFinishedNow(job: DaemonJob, entry: Machine, appName: string): Promise<void> {
        const user = await AppNodes.userFor(job);
        if (user === null) return;
        const own = job.machine_id === entry.id && job.service === appName;
        if (own && ['deploy', 'rollback'].includes(job.kind) && job.state === 'succeeded' && (await AppNodes.rows(entry, appName)).length > 0) {
            await this.roll(entry, appName, user);
        }

        for (const row of await AppRemote.query().where('job_id', job.id).where('machine_id', entry.id).where('service', appName).with('machine', 'node').get()) {
            if (job.state !== 'succeeded') {
                if (job.kind === 'upstreams' && ['evicting', 'lost'].includes(row.state)) {
                    // The proxy may still send to them: they keep running, and the list goes again (checkNodes).
                    await row.forceFill({ state: row.state === 'lost' ? 'lost' : 'failed', job_id: null, proxy_owed: true }).save();
                    continue;
                }
                const message = isRecord(job.error) ? job.error.message : null;
                await this.fail(row, typeof message === 'string' ? message : ScalingReason.of('The machine couldn’t make the change.'), user, job.kind === 'upstreams');
                continue;
            }
            try {
                await this.advance(row, job, user);
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                await this.fail(row, e.message, user);
            }
        }

        if (own && job.kind === 'upstreams') {
            // Changes made while this list was on its way go now.
            const waiting = job.state === 'succeeded' && (await AppRemote.query().where('machine_id', entry.id).where('service', appName)
                .where('proxy_owed', true).whereNull('job_id').exists());
            if (waiting || !(await AppNodes.sentNow(job, entry, appName))) {
                try {
                    await this.pushUpstreams(entry, appName, user);
                } catch (e) {
                    if (!(e instanceof RuntimeException)) throw e;
                    report(e);
                }
            }
        }
        await this.resume(entry, appName, user);
    }

    private async advance(row: AppRemote, job: DaemonJob, user: User): Promise<void> {
        const result = isRecord(job.result) ? job.result : {};
        const ports = AppNodes.portsOf(result);
        const entry = await entryOf(row);
        const node = await nodeOf(row);
        const project = await AppNodes.project(entry, row.service);

        switch (row.state) {
            case 'starting':
            case 'rolling': {
                await row.forceFill({
                    state: row.state === 'starting' ? 'exposing' : 'roll_exposing',
                    pending_ports: ports,
                    replicas: ports.length,
                    commit: typeof result.commit === 'string' ? result.commit : row.commit,
                    job_id: null,
                }).save();
                // Sent requests only once the network job offering exactly these is done.
                const offered = await this.offer(project, node, user);
                if (offered === null) {
                    throw new RuntimeException(ScalingReason.of(':machine’s private network couldn’t be brought up to offer them.', { machine: node.name }).translated());
                }
                await row.forceFill({ job_id: offered.id }).save();
                break;
            }

            case 'adding':
                // The entry sends to them now: they count.
                await row.forceFill({ state: 'serving', job_id: null }).save();
                await (await AppNodes.loadBalancing()).syncIfActive(entry, row.service, user);
                await this.follow(row, user);
                break;

            case 'lost':
                // Its proxy stopped sending to them.
                await row.forceFill({ job_id: null }).save();
                break;

            case 'swapping': {
                // The entry sends to the new version now. Edge proxies and
                // machines serving the domains themselves may still send to
                // the old one: they move over first, and it goes once each
                // has said so (proxiesFinished()).
                const told = await (await AppNodes.loadBalancing()).routeRoll(entry, row.service, user);
                if (told.length > 0) {
                    await row.forceFill({ state: 'unrouting', job_id: told[told.length - 1] }).save();
                    break;
                }
                await this.retire(row, user);
                break;
            }

            case 'retiring':
                await row.forceFill({ state: 'serving', old_ports: null, job_id: null }).save();
                await this.offer(project, node, user);
                await (await AppNodes.loadBalancing()).syncIfActive(entry, row.service, user);
                await this.follow(row, user);
                break;

            case 'draining':
            case 'removing': {
                const scale = await this.send(node, user, 'scale', {
                    type: 'scale', service: row.service, replicas: row.target,
                    drain_secs: AppScaling.DRAIN_SECS, elsewhere: true,
                }, row.service);
                await row.forceFill({ state: row.state === 'draining' ? 'shrinking' : 'stopping', job_id: scale.id }).save();
                break;
            }

            case 'shrinking':
                await row.forceFill({ state: 'serving', ports, replicas: ports.length, job_id: null }).save();
                await this.offer(project, node, user);
                await (await AppNodes.loadBalancing()).syncIfActive(entry, row.service, user);
                await this.follow(row, user);
                break;

            case 'evicting':
                // Out of the proxy now: safe to stop.
                await row.forceFill({ state: 'failed', job_id: null }).save();
                await this.stopThere(row, user);
                await this.offer(project, node, user);
                await (await AppNodes.loadBalancing()).syncIfActive(entry, row.service, user);
                break;

            case 'stopping': {
                const service = row.service;
                await row.delete();
                await this.offer(project, node, user);
                await (await AppNodes.loadBalancing()).syncIfActive(entry, service, user);
                break;
            }
        }
    }

    /** The old version of a machine's copies goes: nothing sends to it any more. */
    private async retire(row: AppRemote, user: User): Promise<void> {
        const retire = await this.send(await nodeOf(row), user, 'retire', { type: 'retire', service: row.service }, row.service);
        await row.forceFill({ state: 'retiring', job_id: retire.id }).save();
    }

    /**
     * An edge proxy, or a machine serving the app's domains itself, took a new list of copies.
     * Copies whose old version waits for every such proxy to move over (`unrouting`) are retired
     * once none is still on its way. A proxy that failed to take it is left to the next sync: the
     * old version can't be kept forever.
     */
    private async proxiesFinished(job: DaemonJob): Promise<void> {
        const service = job.service;
        if (typeof service !== 'string') return;
        const rows = await AppRemote.query().where('service', service).where('state', 'unrouting').with('machine', 'node').get();
        const seen = new Set<number>();
        for (const first of rows) {
            if (seen.has(first.machine_id)) continue;
            seen.add(first.machine_id);
            const entry = await entryOf(first);
            const user = await AppNodes.userFor(job);
            if (user === null) continue;
            try {
                await AppNodes.locked(
                    entry,
                    service,
                    async () => {
                        const { AppLoadBalancing } = await import('./LoadBalancing/AppLoadBalancing');
                        if (await AppLoadBalancing.routing(entry, service)) return;
                        for (const row of await AppRemote.query().where('machine_id', entry.id).where('service', service).where('state', 'unrouting').with('machine', 'node').get()) {
                            try {
                                await this.retire(row, user);
                            } catch (e) {
                                if (!(e instanceof RuntimeException)) throw e;
                                await this.fail(row, e.message, user);
                            }
                        }
                    },
                    Math.min(AppNodes.INGEST_WAIT, AppNodes.lockWait),
                );
            } catch (e) {
                // checkNodes() finds it waiting and retires it.
                if (!(e instanceof LockTimeoutException)) throw e;
                report(e);
            }
        }
    }

    /** A network job finished on a machine: copies it was offering are sent requests now, or, if it failed, stop waiting for it. */
    async networkFinished(network: DaemonJob, user: User): Promise<void> {
        const rows = await AppRemote.query().where('job_id', network.id).whereIn('state', ['exposing', 'roll_exposing']).with('machine').get();
        for (const group of byApp(rows)) {
            const first = group[0];
            const entry = await entryOf(first);
            try {
                await AppNodes.locked(entry, first.service, () => this.networkFinishedFor(network, entry, first.service, user));
            } catch (e) {
                if (!(e instanceof LockTimeoutException)) throw e;
                report(e);
            }
        }
    }

    private async networkFinishedFor(network: DaemonJob, entry: Machine, appName: string, user: User): Promise<void> {
        const waiting: number[] = [];
        // Staged first only where every machine's daemon can take a staged
        // release back (`retire` with `rollback`) if another fails.
        let coordinated = (await AppScaling.setting(entry, appName)).coordinatedRollout;
        if (coordinated) {
            for (const r of await AppNodes.rows(entry, appName)) {
                if (!DaemonJobQueue.canCoordinateRollout(await nodeOf(r))) {
                    coordinated = false;
                    break;
                }
            }
        }
        const rollReleaseIds = new Set<string>();

        for (const row of await AppRemote.query().where('job_id', network.id).where('machine_id', entry.id).where('service', appName)
            .whereIn('state', ['exposing', 'roll_exposing']).with('machine', 'node').get()) {
            if (network.state !== 'succeeded') {
                const message = isRecord(network.error) ? network.error.message : null;
                await this.fail(row, typeof message === 'string' ? message : ScalingReason.of('The machine couldn’t bring its private network up.'), user);
                continue;
            }
            const pending = ints(row.pending_ports ?? []);
            if (row.state === 'roll_exposing' && coordinated) {
                // Stage this node's new release; traffic switches once every rolling node is ready.
                await row.forceFill({ state: 'roll_staged', pending_ports: pending, job_id: null }).save();
                if (typeof row.release_id === 'string' && row.release_id !== '') rollReleaseIds.add(row.release_id);
                continue;
            }
            // Both count once the entry's proxy says it sends to them.
            await row.forceFill(row.state === 'exposing'
                ? { state: 'adding', ports: pending, pending_ports: null }
                : { state: 'swapping', old_ports: row.serving(), ports: pending, pending_ports: null }).save();
            waiting.push(row.id);
        }

        // If all rolling nodes for a release are now staged (and none failed/aborted), switch traffic together.
        for (const releaseId of rollReleaseIds) {
            const ofRelease = () => AppRemote.query().where('machine_id', entry.id).where('service', appName).where('release_id', releaseId);
            if (await ofRelease().whereIn('state', ['failed', 'evicting', 'lost']).exists()) {
                await this.abortStagedRollout(entry, appName, releaseId, user, 'another machine failed');
                continue;
            }
            if (await ofRelease().whereIn('state', ['rolling', 'roll_exposing']).exists()) continue;
            for (const stagedRow of await ofRelease().where('state', 'roll_staged').get()) {
                const pending = ints(stagedRow.pending_ports ?? []);
                await stagedRow.forceFill({ state: 'swapping', old_ports: stagedRow.serving(), ports: pending, pending_ports: null }).save();
                waiting.push(stagedRow.id);
            }
        }

        if (waiting.length === 0) return;
        try {
            await this.pushUpstreams(entry, appName, user, waiting);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            for (const row of await AppRemote.query().whereIn('id', waiting).with('machine', 'node').get()) {
                await this.fail(row, e.message, user);
            }
        }
    }

    /**
     * Copies on machines that stopped reporting stop being sent requests, and a step that
     * never heard back from its job stops waiting. Lists the entry's proxy never took go
     * again once it can be asked, and copies waiting to be replaced go once the new ones serve.
     */
    async checkNodes(): Promise<number> {
        if (blank(config('daemon.multi_server_since')) || (!(await AppRemote.query().exists()) && (await AppNodes.listedEntries()).length === 0)) {
            return 0;
        }
        const rows = await AppRemote.query().whereNotIn('state', ['failed', 'lost']).with('machine.workspace.owner', 'node').get();
        if (await AppNodes.panelLate()) {
            const why = ScalingReason.of('Holding steady: the panel went a while without hearing from any machine, which points at the panel, not them. Their copies stay in the proxy until it hears from them again.');
            const seen = new Set<string>();
            for (const row of rows) {
                if ((await nodeOf(row)).isReporting()) continue;
                const key = `${row.machine_id}|${row.service}`;
                if (seen.has(key)) continue;
                seen.add(key);
                const entry = await entryOf(row);
                const total = await AppScaling.total(entry, row.service);
                await AppScaling.record(entry, row.service, 'hold', total, total, why);
            }

            return 0;
        }

        let changed = 0;
        for (const group of byApp(rows)) {
            const first = group[0];
            try {
                changed += await AppNodes.locked(await entryOf(first), first.service, () => this.checkRows(group.map((row) => row.id)), 5);
            } catch (e) {
                // A step of the app is under way: next minute.
                if (!(e instanceof LockTimeoutException)) throw e;
            }
        }

        changed += await this.retryOwed();
        changed += await this.settle();

        const replacing = await AppRemote.query().where('state', 'replacing').with('machine.workspace.owner').get();
        for (const group of byApp(replacing)) {
            const entry = await entryOf(group[0]);
            const user = await ownerOf(entry);
            if (user !== null) {
                try {
                    await this.resume(entry, group[0].service, user);
                } catch (e) {
                    // Next minute.
                    if (!(e instanceof LockTimeoutException)) throw e;
                }
            }
        }

        return changed;
    }

    /**
     * Whether the panel is the one that's late: it took no machine's report in INGEST_QUIET,
     * or didn't within LOST_AFTER of reports coming back. Machines report every few seconds,
     * so while any one gets through the panel's intake works, and a machine that's quiet then
     * really is, however many others are. After a gap every machine gets LOST_AFTER from when
     * reports came back (reported()) to be heard again before any is marked lost. A gap in
     * these checks themselves (CHECKS_QUIET) counts as one too: the panel may have been down
     * with them, and its first report back can hide that.
     */
    static async panelLate(): Promise<boolean> {
        const at = now().getTimestamp();
        const checked = await Cache.get('app-nodes:checked-at');
        await Cache.forever('app-nodes:checked-at', at);
        if (Number.isInteger(checked) && at - (checked as number) > AppNodes.CHECKS_QUIET) {
            await AppNodes.holdFromNow();
        }
        const newest = await Machine.query().whereNotNull('uid').max('last_seen_at');
        if (newest === null || newest === undefined || Carbon.parse(newest as string).lt(now().subSeconds(AppNodes.INGEST_QUIET))) {
            await AppNodes.holdFromNow();

            return true;
        }

        return Cache.has('app-nodes:panel-late');
    }

    /**
     * A machine's report got through: when it's the first in over INGEST_QUIET from any
     * machine, every machine gets LOST_AFTER from now to be heard again (panelLate()).
     */
    static async reported(): Promise<void> {
        if (blank(config('daemon.multi_server_since'))) return;
        const at = now().getTimestamp();
        const last = await Cache.get('app-nodes:reported-at');
        if (Number.isInteger(last) && at - (last as number) > AppNodes.INGEST_QUIET) {
            await AppNodes.holdFromNow();
        }
        // Machines report every few seconds: noting it every few is enough.
        if (!Number.isInteger(last) || at - (last as number) >= 5) {
            await Cache.forever('app-nodes:reported-at', at);
        }
    }

    /** Nothing is marked lost or stuck for LOST_AFTER from now. */
    private static async holdFromNow(): Promise<void> {
        await Cache.put('app-nodes:panel-late', now().getTimestamp(), AppNodes.LOST_AFTER);
    }

    /** One app's rows, read again under its lock. */
    private async checkRows(ids: number[]): Promise<number> {
        let changed = 0;
        const rows = await AppRemote.query().whereKey(ids).whereNotIn('state', ['failed', 'lost']).with('machine.workspace.owner', 'node').get();
        const jobs = await AppNodes.jobs(rows);
        for (const row of rows) {
            const node = await nodeOf(row);
            const entry = await entryOf(row);
            const user = await ownerOf(entry);
            const quiet = node.last_seen_at == null || node.last_seen_at.lt(now().subSeconds(AppNodes.LOST_AFTER));
            if (quiet) {
                const why = ScalingReason.of(':machine stopped reporting, so its copies were taken out of the proxy.', { machine: node.name });
                if (row.state === 'stopping') {
                    // Out of the proxy already, and on its way out.
                    await row.delete();
                } else {
                    // The proxy may send to them until it says otherwise.
                    await row.forceFill({ state: 'lost', ports: [], pending_ports: null, old_ports: null, job_id: null, proxy_owed: true, failed_at: now(), error: why.english() }).save();
                    const total = await AppScaling.total(entry, row.service);
                    await AppScaling.record(entry, row.service, 'hold', total, total, why);
                    if (user !== null) {
                        await (await AppNodes.loadBalancing()).syncIfActive(entry, row.service, user);
                        try {
                            await this.pushUpstreams(entry, row.service, user, [row.id]);
                        } catch (e) {
                            if (!(e instanceof RuntimeException)) throw e;
                            report(e);
                        }
                    }
                }
                changed++;
                continue;
            }
            if (row.state === 'replacing') continue;
            if (row.state === 'roll_staged') {
                // Never leave staged rows stuck forever if a sibling went lost or timed out.
                const releaseId = row.release_id;
                const stillRolling = typeof releaseId === 'string' && releaseId !== '' && (await AppRemote.query()
                    .where('machine_id', row.machine_id)
                    .where('service', row.service)
                    .where('release_id', releaseId)
                    .whereIn('state', ['rolling', 'roll_exposing'])
                    .exists());
                const staleStaged = row.updated_at == null || row.updated_at.lt(now().subMinutes(15));
                if (user !== null && typeof releaseId === 'string' && releaseId !== '' && (!stillRolling || staleStaged)) {
                    await this.abortStagedRollout(entry, row.service, releaseId, user, 'staged rollout timed out');
                    changed++;
                }
                continue;
            }
            // A step whose job is over without a word, or went quiet.
            if (row.busy() && user !== null) {
                const job = row.job_id === null ? undefined : jobs.get(row.job_id);
                const stuck = job === undefined
                    ? row.updated_at == null || row.updated_at.lt(now().subMinutes(10))
                    : (!job.isActive() && (job.updated_at?.lt(now().subMinutes(2)) ?? false)) || job.isStale();
                if (stuck && row.state === 'unrouting') {
                    // A proxy never said it moved over: the old version can't wait forever.
                    try {
                        await this.retire(row, user);
                    } catch (e) {
                        if (!(e instanceof RuntimeException)) throw e;
                        await this.fail(row, e.message, user);
                    }
                    changed++;
                } else if (stuck && row.state === 'evicting') {
                    // The proxy may still send to them: they keep running until it says it doesn't.
                    await row.forceFill({ state: 'failed', job_id: null, proxy_owed: true }).save();
                    changed++;
                } else if (stuck) {
                    await this.fail(row, ScalingReason.of('The machine never said how the change went.'), user);
                    changed++;
                }
            }
        }

        return changed;
    }

    /** The jobs rows wait on, read at once. */
    private static async jobs(rows: AppRemote[]): Promise<Map<string, DaemonJob>> {
        const ids = [...new Set(rows.map((row) => row.job_id).filter((id): id is string => typeof id === 'string' && id !== ''))];
        if (ids.length === 0) return new Map();

        return new Map((await DaemonJob.query().whereKey(ids).get()).map((job) => [job.id, job]));
    }

    /**
     * Starts the app's copies on `node` again: on a machine marked lost that reports again,
     * `count` of them, through the same steps as more copies; on one where some stopped, as
     * many as it had, by a scale there, then offered and listed again like new ones.
     *
     * @throws RuntimeException when it can't be sent
     */
    async restartThere(entry: Machine, appName: string, node: Machine, count: number, user: User): Promise<DaemonJob | null> {
        const changing = () => new RuntimeException(ScalingReason.of(':app’s copies on :machine are still changing.', { app: appName, machine: node.name }).translated());
        try {
            return await AppNodes.locked(entry, appName, async () => {
                const row = await AppRemote.query().where('machine_id', entry.id).where('service', appName).where('node_machine_id', node.id).first();
                if (row === null || row.busy()) throw changing();
                if (['lost', 'failed'].includes(row.state)) return this.setTargetNow(entry, appName, node, count, user);
                const job = await this.send(node, user, 'scale', { type: 'scale', service: appName, replicas: Math.trunc(row.replicas), drain_secs: AppScaling.DRAIN_SECS, elsewhere: true }, appName);
                await row.forceFill({ state: 'starting', target: row.replicas, job_id: job.id, error: null }).save();

                return job;
            }, 10);
        } catch (e) {
            if (!(e instanceof LockTimeoutException)) throw e;
            throw changing();
        }
    }

    /**
     * A machine marked lost reports again, but the app has the copies it needs: the ones
     * still running there stop. Its proxy stopped sending to them already; they go the way of
     * any copies taken away (`removing`, then a scale to 0 there), and the row with them.
     *
     * @throws RuntimeException when it can't be done now
     */
    async retireLost(entry: Machine, appName: string, node: Machine, user: User): Promise<void> {
        const changing = () => new RuntimeException(ScalingReason.of(':app’s copies on :machine are still changing.', { app: appName, machine: node.name }).translated());
        try {
            await AppNodes.locked(entry, appName, async () => {
                const row = await AppRemote.query().where('machine_id', entry.id).where('service', appName).where('node_machine_id', node.id).with('machine', 'node').first();
                if (row === null || row.state !== 'lost' || row.proxy_owed || row.job_id !== null) throw changing();
                await this.remove([row], entry, appName, user);
            }, 10);
        } catch (e) {
            if (!(e instanceof LockTimeoutException)) throw e;
            throw changing();
        }
    }

    /** Sends the entry's proxy its list again where the last one failed, couldn't be sent, or never answered, once the entry can be asked. */
    private async retryOwed(): Promise<number> {
        // A list that went quiet is owed again.
        const listed = await AppRemote.query().whereIn('state', ['failed', 'lost']).whereNotNull('job_id').get();
        const jobs = await AppNodes.jobs(listed);
        for (const row of listed) {
            const job = jobs.get(String(row.job_id));
            if (job === undefined || job.isStale() || (!job.isActive() && (job.updated_at?.lt(now().subMinutes(2)) ?? false))) {
                await row.forceFill({ job_id: null, proxy_owed: true }).save();
            }
        }

        let sent = 0;
        const pairs: [Machine, string][] = [];
        for (const row of await AppRemote.query().where('proxy_owed', true).whereNull('job_id').with('machine.workspace.owner').get()) {
            pairs.push([await entryOf(row), row.service]);
        }
        // A list out of date once the last one sent is over. Only the machines with copies
        // elsewhere, or that sent a list lately: by machine, so it's read through its index.
        const entries = [...new Set([...(await AppRemote.query().distinct().pluck<number>('machine_id')), ...(await AppNodes.listedEntries())])];
        if (entries.length > 0) {
            const lists = await DaemonJob.query().whereIn('machine_id', entries).where('created_at', '>=', now().subDay())
                .where('kind', 'upstreams').whereNotNull('service')
                .with('machine.workspace.owner').orderByDesc('created_at').get();
            const seen = new Set<string>();
            for (const job of lists) {
                const key = `${job.machine_id}|${job.service}`;
                if (seen.has(key)) continue;
                seen.add(key);
                if (!(!job.isActive() || job.isStale() || (job.created_at?.lt(now().subMinutes(30)) ?? false))) continue;
                const machine = await job.related<Machine>('machine');
                if (await AppNodes.sentNow(job, machine, String(job.service))) continue;
                pairs.push([machine, String(job.service)]);
            }
        }
        const done = new Set<string>();
        for (const [entry, appName] of pairs) {
            const key = `${entry.id}|${appName}`;
            if (done.has(key)) continue;
            done.add(key);
            const user = await ownerOf(entry);
            if (user === null || (await this.queue.unavailable(entry, 'upstreams')) !== null || (await AppNodes.pushing(entry, appName)) !== null) continue;
            try {
                await this.pushUpstreams(entry, appName, user);
                sent++;
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                report(e);
            }
        }

        return sent;
    }

    /**
     * Forgets copies that failed or were lost on machines the app no longer picks, once its
     * proxy has stopped sending to them. Failed copies were stopped already; lost ones run
     * until their machine reports again, so they're forgotten then, and stopped.
     */
    private async settle(): Promise<number> {
        let forgotten = 0;
        const rows = await AppRemote.query().whereIn('state', ['failed', 'lost']).where('proxy_owed', false).whereNull('job_id')
            .with('machine.workspace.owner', 'node').get();
        for (const row of rows) {
            const entry = await entryOf(row);
            const node = await nodeOf(row);
            const user = await ownerOf(entry);
            if ((await AppScaling.setting(entry, row.service)).nodes.includes(node.id)) continue;
            if (row.state === 'lost') {
                if (user === null || !node.isReporting()) continue;
                await this.stopThere(row, user);
            }
            const project = await AppNodes.project(entry, row.service);
            await row.delete();
            forgotten++;
            if (user !== null && node.workspace_id === entry.workspace_id) {
                await this.offer(project, node, user);
            }
        }

        return forgotten;
    }

    /** Copies on a machine wait to be taken away until the copies replacing them serve. */
    async replaceLater(row: AppRemote, target: number): Promise<void> {
        await row.forceFill({ state: 'replacing', target, error: null }).save();
    }

    /**
     * Takes away copies that were waiting for their replacements, once nothing else of the
     * app is changing. If a replacement failed they're kept; also when it takes longer than
     * REPLACE_WITHIN.
     */
    async resume(entry: Machine, appName: string, user: User): Promise<void> {
        await AppNodes.locked(entry, appName, () => this.resumeNow(entry, appName, user));
    }

    private async resumeNow(entry: Machine, appName: string, user: User): Promise<void> {
        const rows = await AppNodes.rows(entry, appName);
        const waiting = rows.filter((row) => row.state === 'replacing');
        if (waiting.length === 0) return;
        const since = Math.min(...waiting.map((row) => row.updated_at?.getTimestamp() ?? 0));
        const busy = rows.some((row) => row.state !== 'replacing' && row.busy()) || (await AppScaling.pending(entry, appName)) !== null;
        if (busy && since >= now().subSeconds(AppNodes.REPLACE_WITHIN).getTimestamp()) return;
        // Copies that failed or were lost since they began waiting.
        const failed = busy
            || rows.some((row) => ['failed', 'lost'].includes(row.state) && (row.failed_at?.getTimestamp() ?? 0) >= since)
            || (await DaemonJob.query().where('machine_id', entry.id).where('service', appName).where('kind', 'scale')
                .whereIn('state', ['failed', 'refused']).where('created_at', '>=', Carbon.createFromTimestamp(since)).exists());
        for (const row of waiting) {
            const node = await nodeOf(row);
            await row.forceFill({ state: 'serving' }).save();
            if (failed) {
                await row.forceFill({ target: row.replicas }).save();
                const total = await AppScaling.total(entry, appName);
                await AppScaling.record(entry, appName, 'refused', total, total, busy
                    ? ScalingReason.of('Copies on :machine were kept: the copies meant to replace them took longer than :minutes minutes.', { machine: node.name, minutes: Math.trunc(AppNodes.REPLACE_WITHIN / 60) })
                    : ScalingReason.of('Copies on :machine were kept: the copies meant to replace them didn’t start.', { machine: node.name }));
                // A deploy made while they waited reaches them now.
                await this.follow(row, user);
                continue;
            }
            try {
                if ((await this.setTarget(entry, appName, node, Math.trunc(row.target), user)) === null) {
                    await this.follow(row, user);
                }
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                const total = await AppScaling.total(entry, appName);
                await AppScaling.record(entry, appName, 'refused', total, total, ScalingReason.of('Copies on :machine were kept: :error', { machine: node.name, error: e.message }));
                await this.follow(row, user);
            }
        }
    }

    /** The app is gone or stopped on its own machine: its copies elsewhere stop straight away, and the machines stop offering them. */
    async forget(entry: Machine, appName: string, user: User, tellEntry = true): Promise<void> {
        const project = await AppNodes.project(entry, appName);
        const rows = await AppNodes.rows(entry, appName);
        if (rows.length === 0) return;
        for (const row of rows) {
            await this.stopThere(row, user);
            const node = await nodeOf(row);
            await row.delete();
            if (node.workspace_id === entry.workspace_id) await this.offer(project, node, user);
        }
        if (!tellEntry) return;
        // Started again, it sends to its own copies only.
        try {
            await this.pushUpstreams(entry, appName, user);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            report(e);
        }
    }

    /**
     * The app keeps serving on its own machine, but its copies elsewhere go: its proxy stops
     * sending to them first, then they stop. `unpick` also clears the machines it may use.
     */
    async takeAway(entry: Machine, appName: string, user: User, unpick = false): Promise<void> {
        const current = (entry.app_settings ?? {})[appName];
        const picked = isRecord(current) && isRecord(current.scaling) ? current.scaling.nodes : undefined;
        if (unpick && picked !== undefined && picked !== null) {
            await AppScaling.changeSettings(entry, appName, (settings) => {
                if (isRecord(settings.scaling)) {
                    delete settings.scaling.nodes;
                    settings.scaling = asPhpArray(settings.scaling);
                }

                return settings;
            });
        }
        await this.remove(await AppNodes.rows(entry, appName), entry, appName, user);
    }

    /** Takes rows of one app out of its proxy, and stops their copies once it says so. */
    private async remove(rows: AppRemote[], entry: Machine, appName: string, user: User): Promise<void> {
        const ids: number[] = [];
        for (const row of rows) {
            // Out of the proxy already, and on its way out.
            if (row.state === 'stopping') continue;
            await row.forceFill({
                state: 'removing', target: 0, ports: [], job_id: null, error: null,
                old_ports: [...new Set([...row.serving(), ...ints(row.old_ports ?? [])])],
            }).save();
            ids.push(row.id);
        }
        if (ids.length === 0) return;
        try {
            await this.pushUpstreams(entry, appName, user, ids);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            // Sent once the entry can be asked (retryOwed()).
            await AppRemote.query().whereIn('id', ids).update({ proxy_owed: true });
            report(e);
        }
    }

    /**
     * A service on the machine was started, stopped or removed by hand. When it's an app's
     * live release, stopping or removing it stops the app's copies elsewhere too.
     */
    async serviceAction(machine: Machine, service: Bag, action: string, user: User): Promise<void> {
        const appName = AppReleases.parse(typeof service.name === 'string' ? service.name : null)?.app ?? null;
        if (appName === null || ((await AppReleases.find(machine, appName))?.key ?? null) !== (service.key ?? null)) return;
        if (['start', 'restart'].includes(action)) {
            await AppScaling.markStopped(machine, appName, false);
        } else if (['stop', 'remove'].includes(action)) {
            await AppScaling.markStopped(machine, appName, true);
            await this.forget(machine, appName, user);
        }
    }

    /** An app leaves its project: copies elsewhere need the project's network, so they stop, and the machines it may use are cleared. */
    async leftProject(node: ProjectNode, user: User): Promise<void> {
        if (node.isApp() && !(await node.machineMoved())) {
            await this.takeAway(await node.related<Machine>('machine'), node.name, user, true);
        }
    }

    /**
     * A machine leaves its workspace, or is deleted. Its apps' copies on other machines stop,
     * and copies it runs for other machines' apps are taken out of their proxies, then
     * stopped. No machine of the workspace picks it for copies any more.
     */
    async machineLeaving(machine: Machine, user: User | null, deleting = false): Promise<void> {
        const workspace = await machine.related<Workspace | null>('workspace');
        const signedIn = auth().user();
        user ??= (signedIn instanceof User ? signedIn : null) ?? (workspace ? await workspace.related<User | null>('owner') : null);
        try {
            const apps = await AppRemote.query().where('machine_id', machine.id).distinct().pluck<string>('service');
            for (const appName of apps) {
                if (user === null) {
                    await AppRemote.query().where('machine_id', machine.id).where('service', appName).delete();
                    continue;
                }
                if (deleting) await this.forget(machine, String(appName), user, false);
                else await this.takeAway(machine, String(appName), user);
            }
            const here = byApp(await AppRemote.query().where('node_machine_id', machine.id).with('machine', 'node').get());
            for (const rows of here) {
                const entry = await entryOf(rows[0]);
                const appName = rows[0].service;
                if (user !== null && !deleting) {
                    await this.remove(rows, entry, appName, user);
                    continue;
                }
                await AppRemote.query().whereKey(rows.map((row) => row.id)).delete();
                if (user === null) continue;
                try {
                    await this.pushUpstreams(entry, appName, user);
                } catch (e) {
                    if (!(e instanceof RuntimeException)) throw e;
                    report(e);
                }
            }
        } catch (e) {
            // Leaving is never stopped by it. (Code another domain hasn't ported still is.)
            if (e instanceof NotPortedError) throw e;
            report(e);
        }

        // Each app's list is changed under the machine row's lock, so other
        // settings saved meanwhile (load balancing, cloud workers) stay.
        const unpick = async (owner: Machine, id: number | null) => {
            for (const [appName, setting] of Object.entries((owner.app_settings ?? {}) as AppSettings)) {
                const scaling = isRecord(setting) ? setting.scaling : null;
                const listed = isRecord(scaling) || Array.isArray(scaling) ? (scaling as Bag).nodes : null;
                if (!isRecord(listed) && !Array.isArray(listed)) continue;
                await AppScaling.changeSettings(owner, appName, (settings) => {
                    const scaling = settings.scaling;
                    const nodes = isRecord(scaling) || Array.isArray(scaling) ? (scaling as Bag).nodes : null;
                    if (!isRecord(nodes) && !Array.isArray(nodes)) return settings;
                    const left = id === null ? [] : Object.values(nodes).filter((node) => String(node) !== String(id));
                    if (sameList(left, nodes as unknown[])) return settings;
                    if (left.length === 0) {
                        delete (scaling as Bag).nodes;
                        // PHP's emptied array is stored as `[]`, not `{}`.
                        if (Object.keys(scaling as object).length === 0) settings.scaling = [];
                    } else {
                        (scaling as Bag).nodes = left;
                    }

                    return settings;
                });
            }
        };
        // The machines it picked are in the workspace it leaves.
        if (!deleting) await unpick(machine, null);
        const others = await Machine.query().where('workspace_id', machine.workspace_id).whereKeyNot(machine.id).whereNotNull('app_settings').get();
        for (const other of others) await unpick(other, machine.id);
    }

    /**
     * A step failed: its copies stop being sent requests, then stop, and the log says why.
     * Copies the proxy may still send to (`routed`) are stopped only once it has stopped.
     */
    private async fail(row: AppRemote, why: ScalingReason | string, user: User, routed = false): Promise<void> {
        const wasRolling = ['rolling', 'roll_exposing', 'roll_staged'].includes(row.state);
        const failedReleaseId = row.release_id;
        const node = await nodeOf(row);
        const entry = await entryOf(row);
        const sentTo = routed || row.proxy_owed || row.serving().length > 0 || ints(row.old_ports ?? []).length > 0
            || ['draining', 'removing', 'evicting'].includes(row.state);
        // The machine's own words, or ours, which the log shows in its reader's language.
        const reason = typeof why === 'string'
            ? ScalingReason.of('Copies on :machine: :error', { machine: node.name, error: mbCut(why, 400) })
            : ScalingReason.of('Copies on :machine:', { machine: node.name }).andThen(why);
        await row.forceFill({
            state: 'failed', replicas: 0, ports: [], pending_ports: null, old_ports: null, job_id: null, proxy_owed: sentTo, failed_at: now(),
            error: mbCut(typeof why === 'string' ? why : why.english(), 500),
        }).save();
        const total = await AppScaling.total(entry, row.service);
        await AppScaling.record(entry, row.service, 'refused', total, total, reason);

        // If a coordinated rollout failed on one node, unstage siblings and keep their live release serving.
        if (wasRolling && typeof failedReleaseId === 'string' && failedReleaseId !== '') {
            await this.abortStagedRollout(entry, row.service, failedReleaseId, user, node.name);
        }
        if (sentTo) {
            try {
                // Taken on with the list as `evicting`, stopped once it's applied.
                await this.pushUpstreams(entry, row.service, user, [row.id]);
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                report(e);
            }

            return;
        }
        await this.stopThere(row, user);
        await this.offer(await AppNodes.project(entry, row.service), node, user);
    }

    /**
     * Unstages every sibling staged for a failed or timed-out coordinated rollout, sending `retire`
     * with `rollback: true` so the daemon stops the newly staged containers and keeps the prior
     * live release serving without interruption.
     */
    private async abortStagedRollout(entry: Machine, appName: string, failedReleaseId: string, user: User, failedNode: string): Promise<void> {
        const staged = await AppRemote.query()
            .where('machine_id', entry.id)
            .where('service', appName)
            .where('release_id', failedReleaseId)
            .where('state', 'roll_staged')
            .with('node')
            .get();
        if (staged.length === 0) return;
        const total = await AppScaling.total(entry, appName);
        for (const sibling of staged) {
            await sibling.forceFill({ state: 'serving', release_id: null, pending_ports: null, job_id: null }).save();
            const node = await nodeOf(sibling);
            try {
                await this.send(node, user, 'retire', { type: 'retire', service: sibling.service, rollback: true }, sibling.service);
            } catch (e) {
                // Best-effort cleanup of staged release.
                if (!(e instanceof RuntimeException)) throw e;
            }
            await AppScaling.record(
                entry,
                appName,
                'hold',
                total,
                total,
                ScalingReason.of('Coordinated rollout paused on :machine because :failed didn’t stage the new release.', { machine: node.name, failed: failedNode }),
            );
        }
    }

    /** Stops whatever of the app runs on the row's machine, if it can be asked. */
    private async stopThere(row: AppRemote, user: User): Promise<void> {
        try {
            await this.send(await nodeOf(row), user, 'scale', { type: 'scale', service: row.service, replicas: 0, drain_secs: AppScaling.DRAIN_SECS, elsewhere: true }, row.service);
        } catch (e) {
            // Offline: nothing sends it requests, and the next change there replaces it.
            if (!(e instanceof RuntimeException)) throw e;
        }
    }

    /** Brings the project network on `node` up again, with the ports it offers now. */
    private async offer(project: Project | null, node: Machine, user: User): Promise<DaemonJob | null> {
        return project === null ? null : await (await AppNodes.network()).refresh(project, node, user);
    }

    /** The app's last deploy or rollback on its own machine: what's live there now. */
    static async liveJob(entry: Machine, appName: string): Promise<DaemonJob | null> {
        const jobs = await DaemonJob.query().where('machine_id', entry.id).where('service', appName).whereIn('kind', ['deploy', 'rollback'])
            .where('state', 'succeeded').orderByDesc('finished_at').orderByDesc('created_at').limit(20).get();

        return jobs.find((job) => job.kind === 'rollback' || AppDeploys.isApp(isRecord(job.command) ? job.command.job ?? null : null)) ?? null;
    }

    /**
     * The release that's live on the app's own machine: the deploy (or the deploy a rollback
     * went back to) its copies elsewhere are made from, keyed by that job. Null when there's
     * none, or a rollback's release can't be found.
     */
    static async liveRelease(entry: Machine, appName: string): Promise<LiveRelease | null> {
        const last = await AppNodes.liveJob(entry, appName);
        const deploy = last?.kind === 'rollback' ? await AppNodes.restoredBy(last) : last;
        if (last === null || deploy === null) return null;
        const command = isRecord(deploy.command) ? deploy.command : {};
        const spec: Bag = isRecord(command.job) ? { ...command.job } : {};
        delete spec.snapshot_before;
        delete spec.snapshot_also;
        delete spec.repo_token;
        delete spec.registries;

        return { id: last.id, commit: String(spec.commit ?? ''), spec };
    }

    /**
     * The deploy whose release a rollback started again: the last deploy before the rollback
     * that made the container the rollback names; for a daemon that doesn't name it, the last
     * one of its commit.
     */
    static async restoredBy(rollback: DaemonJob): Promise<DaemonJob | null> {
        const result = isRecord(rollback.result) ? rollback.result : {};
        const command = isRecord(rollback.command) && isRecord(rollback.command.job) ? rollback.command.job : {};
        const commit = (typeof result.commit === 'string' ? result.commit : String(command.release ?? '')).toLowerCase();
        const container = typeof result.container === 'string' && result.container !== '' ? result.container.replace(/^\/+/, '') : null;
        if (commit.length < 7) return null;
        const same = (a: string): boolean => {
            const lower = a.toLowerCase();
            return lower.length >= 7 && (lower.startsWith(commit) || commit.startsWith(lower));
        };

        const jobs = await DaemonJob.query().where('machine_id', rollback.machine_id).where('service', rollback.service).where('kind', 'deploy')
            .where('state', 'succeeded').where('created_at', '<=', rollback.created_at ?? now())
            .orderByDesc('created_at').limit(50).get();

        return jobs.find((job) => {
            const spec = isRecord(job.command) ? job.command.job : null;
            if (!AppDeploys.isApp(spec ?? null) || (isRecord(spec) && spec.elsewhere)) return false;
            const jobResult = isRecord(job.result) ? job.result : {};
            const made = typeof jobResult.container === 'string' ? jobResult.container.replace(/^\/+/, '') : null;
            const specCommit = isRecord(spec) ? spec.commit : undefined;
            if (container !== null && made !== null) {
                return made === container && same(String(jobResult.commit ?? specCommit ?? ''));
            }

            return same(String(jobResult.commit ?? '')) || same(String(specCommit ?? ''));
        }) ?? null;
    }

    /** Whether copies of the app on `node` would replace something there: an app of its own by this name (`own`), or copies of another machine's app (`other`). */
    static async clash(node: Machine, appName: string, entry: Machine | null = null): Promise<string | null> {
        return (await AppNodes.clashing([node], appName, entry)).get(node.id) ?? null;
    }

    /** clash() for several machines at once, by machine id. */
    static async clashing(nodes: Machine[], appName: string, entry: Machine | null = null): Promise<Map<number, string | null>> {
        const ids = [...new Set(nodes.map((node) => node.id))];
        const clashes = new Map<number, string | null>();
        if (ids.length === 0) return clashes;
        // Its latest release there decides: copies' deploys go as TRIGGER.
        const last = new Map<number, string | null>();
        for (const job of await DaemonJob.query().whereIn('machine_id', ids).where('service', appName).whereIn('kind', ['deploy', 'release'])
            .where('state', 'succeeded').orderByDesc('created_at').select('machine_id', 'trigger', 'created_at').get()) {
            if (!last.has(job.machine_id)) last.set(job.machine_id, job.trigger ?? null);
        }
        const named = await ProjectNode.query().whereIn('machine_id', ids).where('name', appName).pluck<number>('machine_id');
        const others = entry === null ? [] : await AppRemote.query().whereIn('node_machine_id', ids).where('service', appName)
            .where('machine_id', '!=', entry.id).pluck<number>('node_machine_id');
        for (const id of ids) {
            const own = (last.has(id) && last.get(id) !== AppNodes.TRIGGER) || named.includes(id);
            clashes.set(id, own ? 'own' : others.includes(id) ? 'other' : null);
        }

        return clashes;
    }

    /** Why the app's copies can't go on `node` now, in a few words for the Scaling tab, or null when they can. */
    static async unusable(entry: Machine, appName: string, node: Machine, candidate: boolean): Promise<string | null> {
        if (!candidate) return __('private network not up');
        if (!DaemonJobQueue.canRunElsewhere(node)) return __('daemon too old');
        switch (await AppNodes.clash(node, appName, entry)) {
            case 'own':
                return __('runs its own :app', { app: appName });
            case 'other':
                return __('runs another machine’s :app', { app: appName });
            default:
                return null;
        }
    }

    /**
     * The live release, as a release of copies for another machine's proxy: no domains, no
     * release or post-deploy command (they ran on the app's own machine).
     */
    private async deploy(live: LiveRelease, appName: string, node: Machine, replicas: number, keepPrevious: boolean, user: User): Promise<DaemonJob> {
        // The entry's deploy carries its limits already.
        const spec: Bag = { ...live.spec };
        for (const key of ['domains', 'https', 'proxy', 'release_command', 'post_deploy_command', 'snapshot_also']) delete spec[key];
        spec.elsewhere = true;
        spec.keep_previous = keepPrevious;
        spec.replicas = replicas;

        return this.queue.deploy(node, user, spec, { trigger: AppNodes.TRIGGER, snapshot: false });
    }

    private async send(machine: Machine, user: User, kind: string, job: Bag, appName: string): Promise<DaemonJob> {
        const reason = await this.queue.unavailable(machine, kind, job);
        if (reason !== null) throw new RuntimeException(reason);

        return this.queue.queue(machine, user, kind, job, appName, 600, { trigger: AppNodes.TRIGGER, audit: false });
    }

    /** The local ports a deploy or scale answered with: the release's own container's first, then its copies'. */
    static portsOf(result: Bag): number[] {
        if ((result.replicas ?? null) === 0) return [];
        const ports: number[] = Number.isInteger(result.port) ? [result.port as number] : [];
        for (const copy of valuesOf(result.copies ?? [])) {
            if (isRecord(copy) && Number.isInteger(copy.port)) ports.push(copy.port as number);
        }

        return ports;
    }
}
