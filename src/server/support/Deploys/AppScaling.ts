/**
 * App\Support\Deploys\AppScaling (app/Support/Deploys/AppScaling.php): running an app as
 * several copies on its machine, behind the machine's reverse proxy. Off by default. Set on
 * the app's page, kept with its other switches (machines.app_settings[<app>]['scaling']):
 *
 * - manual: a number of copies, started or stopped straight away;
 * - auto: a minimum and maximum, and the CPU each copy should use, which the autoscaler
 *   (Autoscaler) keeps the app at.
 *
 * The daemon does the work in a `scale` job. Every decision, and every time the autoscaler
 * held steady and why, is kept in app_scaling_events for the page's log.
 */
import { transaction } from '@/server/db';
import { LockTimeoutException, type Lock } from '@/server/laravel/cache';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { __ } from '@/server/laravel/translator';
import { Validator, ValidationException } from '@/server/laravel/validation';
import { blank, isNumeric } from '@/server/laravel/validation/support';
import { Limit } from '@/server/enums/Limit';
import { AppElasticNode } from '@/server/models/AppElasticNode';
import type { AppRemote } from '@/server/models/AppRemote';
import { AppScalingEvent } from '@/server/models/AppScalingEvent';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import { ServiceSample } from '@/server/models/ServiceSample';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { AppDeploys } from './AppDeploys';
import { AppLimits } from './AppLimits';
import { AppNodes } from './AppNodes';
import { AppReleases } from './AppReleases';
import { AppSchedules } from './AppSchedules';
import { Autoscaler } from './Autoscaler';
import { ImageDeploy } from './ImageDeploy';
import type { ElasticNodes } from './ElasticNodes';
import type { AppLoadBalancing } from './LoadBalancing/AppLoadBalancing';
import { ScalingReason } from './ScalingReason';

type Bag = Record<string, unknown>;

export interface ScalingSetting {
    mode: string;
    replicas: number;
    min: number;
    max: number;
    cpuTarget: number;
    memoryTarget: number | null;
    rpsTarget: number | null;
    p95TargetMs: number | null;
    upCooldownSecs: number;
    downCooldownSecs: number;
    maxStep: number;
    coordinatedRollout: boolean;
    sharedStorage: boolean;
    composeService: string | null;
    userId: number | null;
    nodes: number[];
}

/** PHP's (bool) cast of a decoded JSON value. */
const phpBool = (value: unknown): boolean =>
    !(value === undefined || value === null || value === false || value === 0 || value === '' || value === '0' || (Array.isArray(value) && value.length === 0));

export interface ScalingPlan {
    here: number;
    /** By machine id, in PHP's array order. */
    nodes: Map<number, number>;
    total: number;
    /** Machines the autoscaler waits on before starting copies there again (plan(..., auto)). */
    waiting: string[];
}

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);

/** preg_quote() for a JS RegExp. */
const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');

/** A PHP array's values, list or map. */
const valuesOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : []);

/** PHP's empty() for a decoded JSON value. */
const phpEmpty = (value: unknown): boolean =>
    value === undefined || value === null || value === false || value === 0 || value === '' || value === '0'
    || (Array.isArray(value) ? value.length === 0 : isRecord(value) && Object.keys(value).length === 0);

/** A PHP array emptied by unset() is stored as `[]`, not `{}`. */
export function asPhpArray(value: Bag): Bag | unknown[] {
    return Object.keys(value).length === 0 ? [] : value;
}

/** Sorted copy of a list of ids (collect($ids)->sort()->values()->all()). */
const sorted = (ids: number[]): number[] => [...ids].sort((a, b) => a - b);

const sameList = (a: number[], b: number[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

export class AppScaling {
    static readonly phpClass = 'App\\Support\\Deploys\\AppScaling';

    static readonly MAX = 20;

    static readonly DEFAULT_TARGET = 70;

    static readonly MIN_TARGET = 20;

    static readonly MAX_TARGET = 95;

    static readonly MIN_MEMORY_TARGET = 30;

    static readonly MAX_MEMORY_TARGET = 95;

    static readonly MIN_RPS_TARGET = 5;

    static readonly MAX_RPS_TARGET = 100000;

    static readonly MIN_P95_TARGET_MS = 50;

    static readonly MAX_P95_TARGET_MS = 30000;

    static readonly MIN_UP_COOLDOWN = 30;

    static readonly MAX_UP_COOLDOWN = 600;

    static readonly MIN_DOWN_COOLDOWN = 120;

    static readonly MAX_DOWN_COOLDOWN = 3600;

    static readonly MIN_STEP = 1;

    static readonly MAX_STEP = 10;

    static readonly DEFAULT_STEP = 4;

    static readonly COMPOSE_SERVICE_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/;

    static readonly MODES = ['off', 'manual', 'auto'];

    static readonly TRIGGER = 'autoscale';

    /** How long a copy taken out of the proxy has to finish its requests. */
    static readonly DRAIN_SECS = 10;

    /** Memory a copy is counted as needing at the least, in MB. */
    static readonly MIN_COPY_MB = 64;

    private static readonly DATABASES = ['postgres', 'postgresql', 'mysql', 'mariadb', 'mongo', 'mongodb', 'redis', 'valkey', 'keydb', 'dragonfly',
        'clickhouse', 'elasticsearch', 'opensearch', 'cassandra', 'couchdb', 'influxdb', 'rabbitmq', 'minio', 'etcd', 'memcached', 'neo4j', 'cockroach', 'timescaledb'];

    /** Seconds a save waits for the autoscaler to let go of the app. */
    static lockWait = 5;

    constructor(private readonly queue: DaemonJobQueue = DaemonJobQueue.make()) {}

    /** app(AppScaling::class). */
    static make(): AppScaling {
        return app.make<AppScaling>(AppScaling.phpClass, () => new AppScaling());
    }

    /** app(AppLoadBalancing::class), loaded when first used (it imports this module). */
    static async loadBalancing(): Promise<AppLoadBalancing> {
        const { AppLoadBalancing } = await import('./LoadBalancing/AppLoadBalancing');

        return AppLoadBalancing.make();
    }

    /** app(ElasticNodes::class), loaded when first used (it imports this module). */
    static async elasticNodes(): Promise<ElasticNodes> {
        const { ElasticNodes } = await import('./ElasticNodes');

        return ElasticNodes.make();
    }

    /** The most copies an app on this machine may run as: the workspace's limit, and never over MAX. */
    static async most(machine: Machine): Promise<number> {
        const workspace = await machine.related<Workspace | null>('workspace');
        const limit = workspace?.limitOf(Limit.AppCopies) ?? null;

        return Math.max(1, Math.min(AppScaling.MAX, limit ?? AppScaling.MAX));
    }

    /** Held while a person saves an app's scaling and while the autoscaler decides for it. */
    static lock(machine: Machine, app: string): Lock {
        return Cache.lock(`app-scaling:${machine.id}:${app}`, 60);
    }

    static async setting(machine: Machine, app: string): Promise<ScalingSetting> {
        const settings = machine.app_settings?.[app] as unknown;
        let s: Bag = {};
        const raw = isRecord(settings) ? settings.scaling : undefined;
        if (isRecord(raw)) s = raw;
        const int = (key: string, fallback: number): number => (isNumeric(s[key]) ? Math.trunc(Number(s[key])) : fallback);
        const optInt = (key: string, lo: number, hi: number): number | null => (isNumeric(s[key]) ? Math.max(lo, Math.min(hi, Math.trunc(Number(s[key])))) : null);
        // A limit lowered after the app was scaled brings it down to it.
        const most = Object.keys(s).length === 0 ? AppScaling.MAX : await AppScaling.most(machine);
        const min = Math.max(1, Math.min(most, int('min', 1)));
        const composeService = typeof s.compose_service === 'string' && AppScaling.COMPOSE_SERVICE_PATTERN.test(s.compose_service) ? s.compose_service : null;
        const nodes: number[] = [];
        for (const id of valuesOf(s.nodes)) {
            if (Number.isInteger(id) && !nodes.includes(id as number)) nodes.push(id as number);
        }

        return {
            mode: typeof s.mode === 'string' && AppScaling.MODES.includes(s.mode) ? s.mode : 'off',
            replicas: Math.max(1, Math.min(most, int('replicas', 1))),
            min,
            max: Math.max(min, Math.min(most, int('max', 4))),
            cpuTarget: Math.max(AppScaling.MIN_TARGET, Math.min(AppScaling.MAX_TARGET, int('cpu_target', AppScaling.DEFAULT_TARGET))),
            memoryTarget: optInt('memory_target', AppScaling.MIN_MEMORY_TARGET, AppScaling.MAX_MEMORY_TARGET),
            rpsTarget: optInt('rps_target', AppScaling.MIN_RPS_TARGET, AppScaling.MAX_RPS_TARGET),
            p95TargetMs: optInt('p95_target_ms', AppScaling.MIN_P95_TARGET_MS, AppScaling.MAX_P95_TARGET_MS),
            upCooldownSecs: Math.max(AppScaling.MIN_UP_COOLDOWN, Math.min(AppScaling.MAX_UP_COOLDOWN, int('up_cooldown_secs', Autoscaler.UP_COOLDOWN))),
            downCooldownSecs: Math.max(AppScaling.MIN_DOWN_COOLDOWN, Math.min(AppScaling.MAX_DOWN_COOLDOWN, int('down_cooldown_secs', Autoscaler.DOWN_COOLDOWN))),
            maxStep: Math.max(AppScaling.MIN_STEP, Math.min(AppScaling.MAX_STEP, int('max_step', AppScaling.DEFAULT_STEP))),
            coordinatedRollout: phpBool(s.coordinated_rollout),
            sharedStorage: phpBool(s.shared_storage),
            composeService,
            userId: Number.isInteger(s.user_id) ? (s.user_id as number) : null,
            // Other machines of its project copies may run on.
            nodes,
        };
    }

    /** Copies running everywhere: on its own machine and on others. */
    static async total(machine: Machine, app: string): Promise<number> {
        return (await AppScaling.running(machine, app)) + (await AppNodes.replicas(machine, app));
    }

    /** Whether the app was stopped or removed by hand since its live release started. */
    static async stoppedByHand(machine: Machine, app: string): Promise<boolean> {
        const stopped = (machine.app_settings?.[app] as Bag | undefined)?.stopped ?? null;

        return typeof stopped === 'string' && stopped === ((await AppNodes.liveJob(machine, app))?.id ?? null);
    }

    /**
     * Notes the app as stopped by hand (at its live release), or started again. Only the
     * autoscaler reads it, so nothing is noted while the scaling gate is unset or the app
     * isn't scaled; a note left from before is still cleared when it starts.
     */
    static async markStopped(machine: Machine, app: string, stopped: boolean): Promise<void> {
        const current = machine.app_settings?.[app] as unknown;
        const noted = isRecord(current) && current.stopped !== undefined && current.stopped !== null;
        const scaled = !blank(config('daemon.scaling_since')) && (await AppScaling.setting(machine, app)).mode !== 'off';
        if (!noted && (!stopped || !scaled)) return;
        const release = stopped && scaled ? ((await AppNodes.liveJob(machine, app))?.id ?? null) : null;
        await AppScaling.changeSettings(machine, app, (settings) => {
            const mode = isRecord(settings.scaling) ? settings.scaling.mode : null;
            if (release !== null && (mode === 'manual' || mode === 'auto')) return { ...settings, stopped: release };
            const { stopped: _gone, ...rest } = settings;

            return rest;
        });
    }

    /**
     * Changes one app's settings (machines.app_settings[<app>]), read again under a lock on
     * the machine's row and written back with only that app's entry changed, so a save made
     * since `machine` was read is kept. `machine` is given what was written.
     */
    static async changeSettings(machine: Machine, app: string, change: (settings: Bag) => Bag): Promise<void> {
        const written = await transaction(async () => {
            const row = await Machine.query().whereKey(machine.id).lockForUpdate().select('id', 'app_settings').first();
            if (row === null) return null;
            const settings: Bag = structuredClone(isRecord(row.app_settings) ? row.app_settings : {}) as Bag;
            const before: Bag = isRecord(settings[app]) ? (settings[app] as Bag) : {};
            const after = change(structuredClone(before));
            if (JSON.stringify(after) === JSON.stringify(before)) return settings;
            settings[app] = asPhpArray(after);
            await row.forceFill({ app_settings: settings }).save();

            return settings;
        });
        if (written !== null) {
            machine.forceFill({ app_settings: written }).syncOriginalAttribute('app_settings');
        }
    }

    /** A change being made, here or on another machine. */
    static async changing(machine: Machine, app: string): Promise<boolean> {
        return (await AppScaling.pending(machine, app)) !== null || (await AppNodes.busy(machine, app));
    }

    /** Memory free for copies on a machine after the reserve, in MB. Null when it hasn't said. */
    static spareMb(machine: Machine): number | null {
        const totalMb = Math.trunc(Math.trunc(Number((machine.facts as Bag | null)?.memory_bytes ?? 0) || 0) / 1048576);
        if (totalMb <= 0 || machine.memory_used_mb == null) return null;

        return totalMb - machine.memory_used_mb - Math.max(256, Math.trunc(totalMb / 10));
    }

    /** Why copies of this app wouldn't be safe, or null when they would be. */
    static async unsafeReason(machine: Machine, app: string, spec: Bag | null, sharedStorage: boolean | null = null, composeService: string | null = null): Promise<ScalingReason | null> {
        if (spec === null || !AppDeploys.isApp(spec)) {
            return ScalingReason.of('Only apps ServerOS builds or runs from an image can run as several copies.');
        }
        const saved = await AppScaling.setting(machine, app);
        if (!blank(spec.compose_file ?? null)) {
            if (!DaemonJobQueue.canScaleCompose(machine)) {
                return ScalingReason.of('This app runs from a Compose file. Set replicas there instead.');
            }
            const targetService = composeService ?? saved.composeService;
            if (targetService === null || targetService === '') {
                return ScalingReason.of('This app runs from a Compose file. Pick which stateless service in the stack to scale.');
            }
            if (AppScaling.isDatabaseName(targetService)) {
                return ScalingReason.of(':service looks like a database service. Only stateless web or API services in a Compose stack can be scaled.', { service: targetService });
            }
        }
        if (await AppScaling.isDatabase(machine, app, spec)) {
            return ScalingReason.of('This app is a database. Copies of it would each keep their own data, so it runs as one.');
        }
        if (!phpEmpty(spec.volumes)) {
            // Each counts only once the daemon has it: an older one mounts a
            // read-only volume writable and ignores shared storage.
            const allReadOnly = AppScaling.allVolumesReadOnly(Array.isArray(spec.volumes) || isRecord(spec.volumes) ? valuesOf(spec.volumes) : [spec.volumes]) && DaemonJobQueue.canMountReadOnly(machine);
            const shared = (sharedStorage ?? saved.sharedStorage) && DaemonJobQueue.canShareStorage(machine);
            if (!allReadOnly && !shared) {
                return ScalingReason.of('This app keeps data in volumes, and copies would share it. Keep the data in a database or object storage instead.');
            }
        }
        if (AppSchedules.of(machine, app).length > 0) {
            return ScalingReason.of('This app runs scheduled commands, which have to run once. Move them to an app of their own first.');
        }
        const health = spec.health;
        if (!isRecord(health) || blank(health.path ?? null)) {
            return ScalingReason.of('This app has no health check, so a new copy can’t be told to be up before it gets requests. Add one in its deploy settings.');
        }
        const domains = (Array.isArray(spec.domains) ? spec.domains : isRecord(spec.domains) ? Object.values(spec.domains) : spec.domains == null ? [] : [spec.domains]).filter((d) => typeof d === 'string');
        if (domains.length === 0 || machine.proxy === 'none') {
            return ScalingReason.of('Copies share requests through ServerOS’s reverse proxy, so the app needs a domain it serves.');
        }

        return null;
    }

    static allVolumesReadOnly(volumes: unknown[]): boolean {
        return volumes.every((volume) => isRecord(volume) && volume.read_only === true);
    }

    /** Stateless services detected for a Compose app on this machine, without known database service names. */
    static composeServices(machine: Machine, app: string): string[] {
        const found = new Set<string>();
        for (const service of valuesOf(isRecord(machine.inventory) ? machine.inventory.services : null)) {
            if (!isRecord(service)) continue;
            const svc = AppScaling.composeServiceOf(service, app);
            if (svc !== null && !AppScaling.isDatabaseName(svc)) found.add(svc);
        }

        return [...found].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    }

    static isDatabaseName(name: string): boolean {
        const tail = `/${name}`.slice(`/${name}`.lastIndexOf('/') + 1);
        const clean = tail.replace(/[:@][\s\S]*$/, '').toLowerCase();

        return AppScaling.DATABASES.some(
            (db) => clean === db || clean.startsWith(`${db}-`) || clean.startsWith(`${db}_`) || clean.endsWith(`-${db}`) || clean.endsWith(`_${db}`),
        );
    }

    /** Why copies of this app wouldn't be safe, in the reader's language, or null when they would be. */
    static async unsafe(machine: Machine, app: string, spec: Bag | null): Promise<string | null> {
        return (await AppScaling.unsafeReason(machine, app, spec))?.translated() ?? null;
    }

    /** Why the app can't be scaled at all here, in the reader's language, or null when it can. */
    static async unavailable(machine: Machine, app: string, spec: Bag | null, sharedStorage: boolean | null = null, composeService: string | null = null): Promise<string | null> {
        return (await AppScaling.unavailableReason(machine, app, spec, sharedStorage, composeService))?.translated() ?? null;
    }

    /** Why the app can't be scaled at all here, or null when it can. */
    static async unavailableReason(machine: Machine, app: string, spec: Bag | null, sharedStorage: boolean | null = null, composeService: string | null = null): Promise<ScalingReason | null> {
        if (!DaemonJobQueue.canScale(machine)) {
            return ScalingReason.of(':machine’s daemon is too old to run an app as several copies. It updates itself, or run “sudo serverosd update” on the server.', { machine: machine.name });
        }

        return AppScaling.unsafeReason(machine, app, spec, sharedStorage, composeService);
    }

    private static async isDatabase(machine: Machine, app: string, spec: Bag): Promise<boolean> {
        const image = ImageDeploy.of(spec)?.reference ?? null;
        const build = spec.build;
        const name = image !== null ? image.repository : isRecord(build) && typeof build.image === 'string' ? build.image : null;
        if (name !== null) {
            const tail = `/${name}`.slice(`/${name}`.lastIndexOf('/') + 1);
            const last = tail.replace(/[:@][\s\S]*$/, '').toLowerCase();
            if (AppScaling.DATABASES.includes(last)) return true;
        }
        const found = await AppReleases.find(machine, app);

        return (found?.kind ?? null) === 'database';
    }

    /** How many copies the app runs now, as the machine last said. */
    static async running(machine: Machine, app: string): Promise<number> {
        const job = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('service', app)
            .whereIn('kind', ['deploy', 'rollback', 'scale'])
            .where('state', 'succeeded')
            .orderByDesc('finished_at')
            .orderByDesc('created_at')
            .first();
        const replicas = isRecord(job?.result) ? (job.result as Bag).replicas : null;

        return Number.isInteger(replicas) && (replicas as number) > 0 ? (replicas as number) : 1;
    }

    /** A scale of the app the machine is still working on. */
    static async pending(machine: Machine, app: string): Promise<DaemonJob | null> {
        const jobs = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('service', app)
            .where('kind', 'scale')
            .whereIn('state', ['queued', 'running'])
            .where('created_at', '>=', now().subMinutes(30))
            .latest()
            .get();

        return jobs.find((job) => !job.isStale()) ?? null;
    }

    /** What one more copy is counted as needing, in MB: its memory limit, or what its copies use now with a quarter on top. */
    static perCopyMb(machine: Machine, app: string, keys: string[]): number {
        const limit = AppLimits.setting(machine, app)?.memoryMb ?? 0;
        const stats = (machine.service_stats ?? {}) as Record<string, Bag | undefined>;
        const used = keys.map((key) => (isRecord(stats[key]) ? (stats[key] as Bag).memUsed : null)).filter((v) => isNumeric(v)).map(Number);
        const usedMb = used.length === 0 ? 0 : Math.trunc(Math.ceil((used.reduce((a, b) => a + b, 0) / used.length / 1048576) * 1.25));

        return Math.max(Math.trunc(limit), usedMb, AppScaling.MIN_COPY_MB);
    }

    /** How many more copies fit in the machine's free memory. Null when the machine hasn't said how much it has. */
    static fits(machine: Machine, app: string, keys: string[]): number | null {
        const spare = AppScaling.spareMb(machine);

        return spare === null ? null : Math.max(0, Math.floor(spare / AppScaling.perCopyMb(machine, app, keys)));
    }

    /**
     * Where `to` copies go: the app's own machine and each other machine it may use. More
     * copies go where there's the most memory left (its own machine first on a tie); fewer
     * come off other machines first, the one running most, then its own (never below 1).
     *
     * For the autoscaler (`auto`), a machine whose copies failed gets none while they wait to
     * be started again, or once they were started too often (Autoscaler.waiting()): those
     * machines are listed in `waiting`.
     */
    static async plan(machine: Machine, app: string, to: number, auto = false): Promise<ScalingPlan> {
        const setting = await AppScaling.setting(machine, app);
        const keys = await AppScaling.containers(machine, app);
        const per = AppScaling.perCopyMb(machine, app, keys);
        let here = await AppScaling.running(machine, app);
        const nodes = new Map<number, number>();
        // Memory not reported counts as none.
        const room = new Map<string | number, number>([['here', AppScaling.fits(machine, app, keys) ?? 0]]);
        const usable = new Map((await AppNodes.candidates(machine, app)).map((node) => [node.id, node]));
        // Copies on a machine that was lost may still run there, but they're replaced or
        // stopped before any start: their memory is free.
        const held = new Map<number, number>();
        const backingOff = new Set<number>();
        for (const row of await AppNodes.rows(machine, app)) {
            nodes.set(row.node_machine_id, ['failed', 'lost'].includes(row.state) ? 0 : Math.trunc(row.replicas));
            held.set(row.node_machine_id, row.state === 'lost' ? Math.trunc(row.replicas) * per : 0);
            if (auto && (await Autoscaler.waiting(machine, app, row))) backingOff.add(row.node_machine_id);
        }
        const waiting: string[] = [];
        const picked = setting.nodes.map((id) => usable.get(id)).filter((node): node is Machine => node !== undefined);
        const clashes = await AppNodes.clashing(picked, app, machine);
        for (const id of setting.nodes) {
            const node = usable.get(id);
            if (node === undefined || !node.isReporting() || !DaemonJobQueue.canRunElsewhere(node) || (clashes.get(id) ?? null) !== null) continue;
            if (!nodes.has(id)) nodes.set(id, 0);
            if (backingOff.has(id)) {
                room.set(id, 0);
                waiting.push(node.name);
                continue;
            }
            const spare = AppScaling.spareMb(node);
            room.set(id, spare === null ? 0 : Math.max(0, Math.floor((spare + (held.get(id) ?? 0)) / per)));
        }
        // Machines no longer chosen (or gone) give their copies up.
        for (const id of nodes.keys()) {
            if (!room.has(id)) nodes.set(id, 0);
        }
        const sum = () => [...nodes.values()].reduce((a, b) => a + b, 0);
        const busiestOf = <K>(map: Map<K, number>): K | undefined => {
            let best: K | undefined;
            let most = 0;
            for (const [key, n] of map) {
                if (n > 0 && (best === undefined || n > most)) {
                    best = key;
                    most = n;
                }
            }
            return best;
        };
        while (here + sum() > to) {
            const busiest = busiestOf(nodes);
            if (busiest !== undefined) {
                nodes.set(busiest, (nodes.get(busiest) ?? 0) - 1);
            } else if (here > 1) {
                here--;
            } else {
                break;
            }
        }
        while (here + sum() < to) {
            const best = busiestOf(room);
            if (best === undefined) break;
            room.set(best, (room.get(best) ?? 0) - 1);
            if (best === 'here') here++;
            else nodes.set(best as number, (nodes.get(best as number) ?? 0) + 1);
        }

        return { here, nodes, total: here + sum(), waiting };
    }

    /** The app's containers on the machine now: its live release's own and its copies, by service key. */
    static async containers(machine: Machine, app: string): Promise<string[]> {
        const live = (await AppReleases.live(machine))[app] ?? null;
        // A Compose app's copies are its scaled service's containers, named by
        // Compose (serveros-www-web-1), not by commit like a built app's.
        const compose = (await AppScaling.setting(machine, app)).composeService;
        const keys: string[] = [];
        for (const service of valuesOf(machine.inventory?.services ?? [])) {
            if (!isRecord(service) || (service.status ?? null) !== 'running' || typeof service.key !== 'string') continue;
            if (compose !== null && AppScaling.composeServiceOf(service, app) === compose) {
                keys.push(service.key);
                continue;
            }
            const release = AppReleases.parse(typeof service.name === 'string' ? service.name : null);
            if (release === null || release.app !== app || (live !== null && release.commit !== live)) continue;
            keys.push(service.key);
        }

        return keys;
    }

    /** Which service of the app's Compose stack a container runs, from the labels the daemon reports or, without them, its Compose name. */
    private static composeServiceOf(service: Bag, app: string): string | null {
        const name = (typeof service.name === 'string' ? service.name : '').replace(/^\/+/, '');
        if (typeof service.compose_service === 'string' && service.compose_service !== '') {
            const project = service.compose_project ?? null;
            const ours = project === app || project === `serveros-${app}` || name.startsWith(`serveros-${app}-`) || name.startsWith(`${app}-`);

            return ours ? service.compose_service : null;
        }
        const m = new RegExp(`^(?:serveros-)?${escapeRegExp(app)}-([a-zA-Z0-9][a-zA-Z0-9._-]{0,62})-\\d+$`).exec(name);

        return m !== null ? m[1] : null;
    }

    /**
     * The job with the app's copies on it: as many as it should run, when it's scaled and its
     * daemon can. Without scaling the daemon keeps as many as run already, which is one.
     */
    static async forJob(machine: Machine, job: Bag): Promise<Bag> {
        // Copies for another machine's proxy say how many they are.
        if (job.elsewhere) return job;
        const { replicas: _dropped, ...rest } = job;
        const appName = String(job.service ?? '');
        const setting = await AppScaling.setting(machine, appName);
        if (!DaemonJobQueue.canScale(machine)) return rest;
        // Off, or no longer safe to copy: copies that still run go.
        if (setting.mode === 'off' || (await AppScaling.unsafe(machine, appName, rest)) !== null) {
            return (await AppScaling.running(machine, appName)) > 1 ? { ...rest, replicas: 1 } : rest;
        }
        // Auto, or copies spread over machines: the daemon keeps as many as run here when the deploy starts.
        const spread = setting.nodes.length > 0 || (await AppNodes.rows(machine, appName)).length > 0;
        const extra = AppScaling.extra(setting);

        return setting.mode === 'manual' && !spread ? { ...rest, replicas: setting.replicas, ...extra } : { ...rest, ...extra };
    }

    /** What a scale or deploy job says of a Compose service and shared storage, when set. */
    private static extra(setting: ScalingSetting): Bag {
        return {
            ...(setting.composeService !== null ? { compose_service: setting.composeService } : {}),
            ...(setting.sharedStorage ? { shared_storage: true } : {}),
        };
    }

    /**
     * The app was removed (a service_remove of its live release): its scaling and log go with
     * it, and its copies on other machines stop. Removing an older release, or a copy, keeps them.
     */
    static async removed(machine: Machine, key: string, before: Bag, user: User | null = null): Promise<boolean> {
        const gone = valuesOf(before.services).find((service) => isRecord(service) && (service.key ?? null) === key) as Bag | undefined;
        const release = gone !== undefined ? AppReleases.parse(typeof gone.name === 'string' ? gone.name : null) : null;
        if (release === null || release.copy > 1 || ((await AppReleases.live(machine))[release.app] ?? null) !== release.commit) return false;
        const appName = release.app;
        user ??= (await (await machine.related<Workspace | null>('workspace'))?.related<User | null>('owner')) ?? null;
        if (user !== null && (await AppNodes.rows(machine, appName)).length > 0) {
            await AppNodes.make().forget(machine, appName, user);
        }
        await (await AppScaling.loadBalancing()).remove(machine, appName, user);
        await AppScalingEvent.query().where('machine_id', machine.id).where('service', appName).delete();
        let scaled = false;
        // A note that it was stopped by hand goes too.
        await AppScaling.changeSettings(machine, appName, (settings) => {
            scaled = settings.scaling !== undefined && settings.scaling !== null;
            const { scaling: _scaling, stopped: _stopped, ...rest } = settings;

            return rest;
        });

        return scaled;
    }

    /**
     * The app went from its machine without a removal the panel saw (Autoscaler::vanished()):
     * its scaling is turned off, its copies elsewhere stop, and the log says why.
     */
    async vanished(machine: Machine, appName: string): Promise<void> {
        const user = (await (await machine.related<Workspace | null>('workspace'))?.related<User | null>('owner')) ?? null;
        if (user !== null && (await AppNodes.rows(machine, appName)).length > 0) {
            await AppNodes.make().forget(machine, appName, user, false);
        }
        await (await AppScaling.loadBalancing()).remove(machine, appName, user);
        await AppScaling.changeSettings(machine, appName, (settings) => {
            const { scaling: _scaling, stopped: _stopped, ...rest } = settings;

            return rest;
        });
        const total = await AppScaling.running(machine, appName);
        await AppScaling.record(machine, appName, 'refused', total, total, ScalingReason.of('Scaling was turned off: :machine no longer runs any container of :app. Deploy it again to scale it.', { machine: machine.name, app: appName }));
    }

    /** Records a decision. A hold or refusal for the same reason as the one before it counts up that row instead of adding one. */
    static async record(
        machine: Machine,
        appName: string,
        action: string,
        from: number,
        to: number,
        reason: ScalingReason | string,
        metrics: Bag | null = null,
        job: DaemonJob | null = null,
        user: User | null = null,
    ): Promise<AppScalingEvent> {
        const why = typeof reason === 'string' ? ScalingReason.of(reason) : reason;
        const text = Array.from(why.english()).slice(0, 500).join('');
        const last = await AppScalingEvent.query().where('machine_id', machine.id).where('service', appName).latest('id').first();
        // Holds that differ only in their numbers (CPU now) are the same hold.
        if (last !== null && ['hold', 'refused'].includes(action) && last.action === action
            && ScalingReason.stored(last.reason_parts, last.reason).shape() === why.shape() && last.from_replicas === from) {
            await last.forceFill({ repeats: last.repeats + 1, reason: text, reason_parts: why.toArray(), metrics, updated_at: now() }).save();

            return last;
        }

        const event = await AppScalingEvent.query().create({
            machine_id: machine.id,
            service: appName,
            action,
            from_replicas: from,
            to_replicas: to,
            reason: text,
            reason_parts: why.toArray(),
            metrics,
            daemon_job_id: job?.id ?? null,
            user_id: user?.id ?? null,
        });

        const old = await AppScalingEvent.query().where('machine_id', machine.id).where('service', appName)
            .orderByDesc('id').skip(AppScalingEvent.KEEP).value<number>('id');
        if (old !== null) {
            await AppScalingEvent.query().where('machine_id', machine.id).where('service', appName).where('id', '<=', old).delete();
        }

        return event;
    }

    /**
     * Starts copies on the app's own machine that stopped again: a scale to the number it
     * runs, so the daemon replaces the ones that died.
     */
    async restartHere(machine: Machine, appName: string, from: number, to: number, user: User, reason: ScalingReason | string, metrics: Bag | null = null): Promise<DaemonJob> {
        const setting = await AppScaling.setting(machine, appName);
        const job = await this.queue.queue(machine, user, 'scale', {
            type: 'scale',
            service: appName,
            replicas: Math.min(await AppScaling.running(machine, appName), await AppScaling.most(machine)),
            drain_secs: AppScaling.DRAIN_SECS,
            ...AppScaling.extra(setting),
        }, appName, 600, { trigger: AppScaling.TRIGGER, audit: false });
        await AppScaling.record(machine, appName, 'up', from, to, reason, metrics, job);

        return job;
    }

    /**
     * Asks the machine to run the app as `to` copies, and logs why. Over several machines,
     * what can't be changed on one is logged, and what started on others goes on; it throws
     * only when nothing could be.
     *
     * @throws RuntimeException when the job can't be sent
     */
    async scale(machine: Machine, appName: string, from: number, to: number, user: User, action: string, reason: ScalingReason | string, metrics: Bag | null = null, auto = false): Promise<DaemonJob | null> {
        const setting = await AppScaling.setting(machine, appName);
        const extra = AppScaling.extra(setting);
        const spread = setting.nodes.length > 0 || (await AppNodes.rows(machine, appName)).length > 0;
        if (!spread) {
            const job = await this.queue.queue(machine, user, 'scale', {
                type: 'scale',
                service: appName,
                replicas: to,
                drain_secs: AppScaling.DRAIN_SECS,
                ...extra,
            }, appName, 600, { trigger: auto ? AppScaling.TRIGGER : null, audit: false });
            await AppScaling.record(machine, appName, action, from, to, reason, metrics, job, auto ? null : user);

            return job;
        }

        // Over machines: each one that changes gets its own steps. Copies that start come
        // first; where others go at the same time (they move to other machines), those go
        // once the new ones serve.
        let why = typeof reason === 'string' ? ScalingReason.of(reason) : reason;
        const plan = await AppScaling.plan(machine, appName, to, auto);
        const nodes = AppNodes.make();
        const rows = new Map((await AppNodes.rows(machine, appName)).map((row) => [row.node_machine_id, row]));
        const have = (id: number): number => {
            const row = rows.get(id);
            return row === undefined || ['failed', 'lost'].includes(row.state) ? 0 : Math.trunc(row.replicas);
        };
        const more = [...plan.nodes].filter(([id, count]) => count > have(id)).map(([id]) => id);
        const fewer = [...plan.nodes].filter(([id, count]) => count < have(id)).map(([id]) => id);
        const runningHere = await AppScaling.running(machine, appName);
        const replacing = (more.length > 0 || plan.here > runningHere) && fewer.length > 0;
        const machines = new Map((await Machine.query().whereIn('id', [...plan.nodes.keys()]).get()).map((m) => [m.id, m]));
        let first: DaemonJob | null = null;
        const where: ScalingReason[] = [];
        const failed: { machine: string; error: string }[] = [];
        let later = 0;
        const retried: number[] = [];
        if (plan.here !== runningHere) {
            first = await this.queue.queue(machine, user, 'scale', {
                type: 'scale',
                service: appName,
                replicas: plan.here,
                drain_secs: AppScaling.DRAIN_SECS,
                ...extra,
            }, appName, 600, { trigger: auto ? AppScaling.TRIGGER : null, audit: false });
            where.push(ScalingReason.of(':count on :machine.', { count: plan.here, machine: machine.name }));
        }
        for (const id of [...more, ...fewer]) {
            const node = machines.get(id);
            const count = plan.nodes.get(id) ?? 0;
            if (node === undefined) continue;
            if (replacing && fewer.includes(id)) {
                // Kept until what replaces them serves; if none of it could be started, kept for good.
                if (failed.length < more.length || plan.here > (await AppScaling.running(machine, appName))) {
                    const row = rows.get(id);
                    if (row === undefined) throw new RuntimeException(ScalingReason.of(':app has no copies on :machine.', { app: appName, machine: node.name }).translated());
                    await nodes.replaceLater(row, count);
                    later++;
                    where.push(ScalingReason.of(':count on :machine once the new copies serve.', { count, machine: node.name }));
                }
                continue;
            }
            let job: DaemonJob | null;
            try {
                job = await nodes.setTarget(machine, appName, node, count, user);
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                // What's started already goes on: the log says what didn't.
                failed.push({ machine: node.name, error: e.message });
                continue;
            }
            if (job !== null) {
                first ??= job;
                where.push(ScalingReason.of(':count on :machine.', { count, machine: node.name }));
                // Copies that failed there, started again: it counts as a start there, as
                // Autoscaler.nodeRepair()'s do.
                if (auto && rows.get(id)?.state === 'failed') retried.push(id);
            }
        }
        if (first === null && failed.length > 0 && later === 0) {
            throw new RuntimeException(failed.map((f) => ScalingReason.of('Not changed on :machine: :error', f).translated()).join(' '));
        }
        for (const part of where) why = why.andThen(part);
        for (const f of failed) why = why.andThen('Not changed on :machine: :error', f);
        if (plan.total !== to) why = why.andThen('Only :count fit in the machines’ memory.', { count: plan.total });
        if (retried.length > 0) metrics = { ...(metrics ?? {}), retried };
        await AppScaling.record(machine, appName, action, from, plan.total, why, metrics, first, auto ? null : user);

        return first;
    }

    /**
     * Saves the app's scaling, and starts or stops copies when that's needed now.
     *
     * @throws ValidationException
     */
    async change(machine: Machine, appName: string, input: Bag, user: User): Promise<{ setting: ScalingSetting; job: DaemonJob | null }> {
        const lock = AppScaling.lock(machine, appName);
        try {
            // The autoscaler holds it for a moment each minute.
            await lock.block(AppScaling.lockWait);
        } catch (e) {
            if (!(e instanceof LockTimeoutException)) throw e;
            throw ValidationException.withMessages({ scaling: __(':app is already being scaled. Try again once that’s finished.', { app: appName }) });
        }
        try {
            return await this.save((await machine.fresh()) ?? machine, appName, input, user);
        } finally {
            await lock.release();
        }
    }

    private async save(machine: Machine, appName: string, input: Bag, user: User): Promise<{ setting: ScalingSetting; job: DaemonJob | null }> {
        const fail = (message: string, field = 'scaling'): never => {
            throw ValidationException.withMessages({ [field]: message });
        };
        const most = await AppScaling.most(machine);
        const data = await Validator.make(input, {
            mode: ['required', `in:${AppScaling.MODES.join(',')}`],
            replicas: ['required_if:mode,manual', 'nullable', 'integer', `between:1,${most}`],
            min: ['required_if:mode,auto', 'nullable', 'integer', `between:1,${most}`],
            max: ['required_if:mode,auto', 'nullable', 'integer', `between:1,${most}`, 'gte:min'],
            cpu_target: ['required_if:mode,auto', 'nullable', 'integer', `between:${AppScaling.MIN_TARGET},${AppScaling.MAX_TARGET}`],
            memory_target: ['sometimes', 'nullable', 'integer', `between:${AppScaling.MIN_MEMORY_TARGET},${AppScaling.MAX_MEMORY_TARGET}`],
            rps_target: ['sometimes', 'nullable', 'integer', `between:${AppScaling.MIN_RPS_TARGET},${AppScaling.MAX_RPS_TARGET}`],
            p95_target_ms: ['sometimes', 'nullable', 'integer', `between:${AppScaling.MIN_P95_TARGET_MS},${AppScaling.MAX_P95_TARGET_MS}`],
            up_cooldown_secs: ['sometimes', 'nullable', 'integer', `between:${AppScaling.MIN_UP_COOLDOWN},${AppScaling.MAX_UP_COOLDOWN}`],
            down_cooldown_secs: ['sometimes', 'nullable', 'integer', `between:${AppScaling.MIN_DOWN_COOLDOWN},${AppScaling.MAX_DOWN_COOLDOWN}`],
            max_step: ['sometimes', 'nullable', 'integer', `between:${AppScaling.MIN_STEP},${AppScaling.MAX_STEP}`],
            coordinated_rollout: ['sometimes', 'boolean'],
            shared_storage: ['sometimes', 'boolean'],
            compose_service: ['sometimes', 'nullable', 'string', 'max:63', `regex:/${AppScaling.COMPOSE_SERVICE_PATTERN.source}/`],
            nodes: ['sometimes', 'nullable', 'array', `max:${AppScaling.MAX}`],
            'nodes.*': ['integer'],
        }, {
            'max.gte': __('The most copies can’t be fewer than the least.'),
            'replicas.between': __('Run between 1 and :max copies.', { max: most }),
            'min.between': __('Run between 1 and :max copies.', { max: most }),
            'max.between': __('Run between 1 and :max copies.', { max: most }),
            'cpu_target.between': __('Aim for between :min% and :max% CPU.', { min: AppScaling.MIN_TARGET, max: AppScaling.MAX_TARGET }),
            'memory_target.between': __('Aim for between :min% and :max% memory.', { min: AppScaling.MIN_MEMORY_TARGET, max: AppScaling.MAX_MEMORY_TARGET }),
            'rps_target.between': __('Aim for between :min and :max requests per second per copy.', { min: AppScaling.MIN_RPS_TARGET, max: AppScaling.MAX_RPS_TARGET }),
            'p95_target_ms.between': __('Aim for between :min ms and :max ms p95 latency.', { min: AppScaling.MIN_P95_TARGET_MS, max: AppScaling.MAX_P95_TARGET_MS }),
            'compose_service.regex': __('Pick a valid Compose service name.'),
        }).validate();

        const spec = await AppDeploys.spec(machine, appName);
        if (spec === null) fail(__(':app has no deploy to scale yet.', { app: appName }));
        const before = await AppScaling.setting(machine, appName);
        const has = (key: string) => Object.prototype.hasOwnProperty.call(data, key);
        const sharedStorage = has('shared_storage') ? phpBool(data.shared_storage) : before.sharedStorage;
        const composeService = has('compose_service')
            ? (typeof data.compose_service === 'string' && data.compose_service.trim() !== '' ? data.compose_service.trim() : null)
            : before.composeService;
        const coordinated = has('coordinated_rollout') ? phpBool(data.coordinated_rollout) : before.coordinatedRollout;
        if (sharedStorage && !before.sharedStorage) {
            const reason = DaemonJobQueue.featureRefusal(machine, 'shared_storage');
            if (reason !== null) fail(reason, 'shared_storage');
        }
        if (coordinated && !before.coordinatedRollout) {
            const reason = DaemonJobQueue.featureRefusal(machine, 'coordinated_rollout');
            if (reason !== null) fail(reason, 'coordinated_rollout');
        }
        if (data.mode !== 'off') {
            const reason = await AppScaling.unavailable(machine, appName, spec, sharedStorage, composeService);
            if (reason !== null) fail(reason);
        }

        const given = data.nodes ?? before.nodes;
        const nodes: number[] = [];
        if (data.mode !== 'off') {
            for (const id of valuesOf(Array.isArray(given) || isRecord(given) ? given : [given])) {
                const n = Math.trunc(Number(id)) || 0;
                if (!nodes.includes(n)) nodes.push(n);
            }
        }
        if (nodes.length > 0) {
            const usable = new Map((await AppNodes.candidates(machine, appName)).map((node) => [node.id, node]));
            if ((await AppNodes.project(machine, appName)) === null) {
                fail(__('Copies on other machines share a project’s private network. Add :app to a project first.', { app: appName }), 'nodes');
            }
            if (!DaemonJobQueue.canRunElsewhere(machine)) {
                fail(__(':machine’s daemon is too old to share :app’s requests with other machines. It updates itself, or run “sudo serverosd update” on the server.', { machine: machine.name, app: appName }), 'nodes');
            }
            const elasticNodeIds = (await AppElasticNode.query()
                .where('machine_id', machine.id)
                .where('service', appName)
                .whereIn('state', [...AppElasticNode.ACTIVE])
                .whereNotNull('node_machine_id')
                .pluck('node_machine_id')).map((v) => Math.trunc(Number(v)));
            for (const id of nodes) {
                const node = usable.get(id);
                if (node === undefined) {
                    if (elasticNodeIds.includes(id)) continue;
                    fail(__('Pick machines of the app’s project whose private network is up.'), 'nodes');
                    return undefined as never;
                }
                const clash = await AppNodes.clash(node, appName, machine);
                if (clash === 'own') fail(__(':machine runs an app of its own called :app, which copies would replace.', { machine: node.name, app: appName }), 'nodes');
                if (clash === 'other') fail(__(':machine runs copies of another machine’s app called :app, which these would replace.', { machine: node.name, app: appName }), 'nodes');
                if (!DaemonJobQueue.canRunElsewhere(node)) {
                    fail(__(':machine’s daemon is too old to run copies for another machine. It updates itself, or run “sudo serverosd update” on the server.', { machine: node.name }), 'nodes');
                }
                if (sharedStorage) {
                    const reason = DaemonJobQueue.featureRefusal(node, 'shared_storage');
                    if (reason !== null) fail(reason, 'nodes');
                }
            }
        }

        const running = await AppScaling.total(machine, appName);
        const int = (v: unknown) => Math.trunc(Number(v));
        const want = data.mode === 'off' ? 1 : data.mode === 'manual' ? int(data.replicas) : Math.max(int(data.min), Math.min(int(data.max), running));
        // While a change is being made, even one that matches what runs now could be undone by it: wait for it.
        if (await AppScaling.changing(machine, appName)) {
            fail(__(':app is already being scaled. Try again once that’s finished.', { app: appName }));
        }
        const moved = !sameList(sorted(nodes), sorted(before.nodes));
        if (want !== running || moved) {
            const busy = await AppDeploys.busy(machine, appName);
            if (busy !== null) {
                fail(busy.kind === 'rollback'
                    ? __(':app is rolling back. Change its copies once that’s finished.', { app: appName })
                    : __(':app is deploying. Change its copies once that’s finished.', { app: appName }));
            }
            const reason = await this.queue.unavailable(machine, 'scale');
            if (reason !== null) fail(reason);
            if (want > running) {
                // One app's copies at a time on a machine, so two never size into the same free memory.
                const other = (await DaemonJob.query().where('machine_id', machine.id).where('kind', 'scale').where('service', '!=', appName)
                    .whereIn('state', ['queued', 'running']).where('created_at', '>=', now().subMinutes(30)).get())
                    .find((job) => !job.isStale()) ?? null;
                if (other !== null) {
                    fail(__(':app is being scaled on :machine. Add copies once that’s finished.', { app: other.service ?? '', machine: machine.name }));
                }
                const fits = nodes.length === 0 && (await AppNodes.rows(machine, appName)).length === 0 ? AppScaling.fits(machine, appName, await AppScaling.containers(machine, appName)) : null;
                if (fits !== null && want - running > fits) {
                    const per = AppScaling.perCopyMb(machine, appName, await AppScaling.containers(machine, appName));
                    fail(fits === 0
                        ? __(':machine has memory for no more copies, at about :mb MB each.', { machine: machine.name, mb: per })
                        : fits === 1
                            ? __(':machine has memory for 1 more copy, at about :mb MB each.', { machine: machine.name, mb: per })
                            : __(':machine has memory for :count more copies, at about :mb MB each.', { machine: machine.name, count: fits, mb: per }), data.mode === 'manual' ? 'replicas' : 'min');
                }
            }
        }

        const current = (machine.app_settings ?? {})[appName];
        const old: Bag | null = isRecord(current) && isRecord(current.scaling) ? (structuredClone(current.scaling) as Bag) : null;
        const optional = (key: string, fallback: number | null): number | null => (has(key) ? (data[key] === null ? null : int(data[key])) : fallback);
        const givenInt = (key: string, fallback: number): number => (has(key) && data[key] !== null ? int(data[key]) : fallback);
        const memoryTarget = optional('memory_target', before.memoryTarget);
        const rpsTarget = optional('rps_target', before.rpsTarget);
        const p95TargetMs = optional('p95_target_ms', before.p95TargetMs);
        const upCooldownSecs = givenInt('up_cooldown_secs', before.upCooldownSecs);
        const downCooldownSecs = givenInt('down_cooldown_secs', before.downCooldownSecs);
        const maxStep = givenInt('max_step', before.maxStep);
        const coordinatedRollout = has('coordinated_rollout') ? phpBool(data.coordinated_rollout) : before.coordinatedRollout;

        const scaling: Bag = Object.fromEntries(
            Object.entries({
                mode: data.mode,
                replicas: data.mode === 'manual' ? int(data.replicas) : null,
                min: data.mode === 'auto' ? int(data.min) : before.mode === 'auto' ? before.min : null,
                max: data.mode === 'auto' ? int(data.max) : before.mode === 'auto' ? before.max : null,
                cpu_target: data.mode === 'auto' ? int(data.cpu_target) : before.mode === 'auto' ? before.cpuTarget : null,
                memory_target: data.mode === 'auto' ? memoryTarget : null,
                rps_target: data.mode === 'auto' ? rpsTarget : null,
                p95_target_ms: data.mode === 'auto' ? p95TargetMs : null,
                up_cooldown_secs: upCooldownSecs !== Autoscaler.UP_COOLDOWN ? upCooldownSecs : null,
                down_cooldown_secs: downCooldownSecs !== Autoscaler.DOWN_COOLDOWN ? downCooldownSecs : null,
                max_step: maxStep !== AppScaling.DEFAULT_STEP ? maxStep : null,
                coordinated_rollout: coordinatedRollout ? true : null,
                shared_storage: sharedStorage ? true : null,
                compose_service: composeService,
                // The autoscaler sends its jobs as whoever set it: auto-scaling,
                // and starting again copies that stopped.
                user_id: data.mode !== 'off' ? user.id : null,
                nodes: nodes.length === 0 ? null : nodes,
            }).filter(([, v]) => v !== null),
        );
        // Turning scaling off clears the load balancer setting before the
        // row is removed. The load balancer lock is held from that write to
        // the removal, or to the rollback when the scale request is refused,
        // so no sync can hand the row and its billed resources to the
        // default driver in between.
        const { AppLoadBalancing } = await import('./LoadBalancing/AppLoadBalancing');
        const lbLock = data.mode === 'off' ? AppLoadBalancing.lock(machine, appName) : null;
        try {
            await lbLock?.block(20);
        } catch (e) {
            if (!(e instanceof LockTimeoutException)) throw e;
            fail(__('Another load balancer update is already running. Try again in a moment.'));
        }
        let job: DaemonJob | null = null;
        try {
            // Written under the machine row's lock, keeping the load balancer
            // and cloud worker settings as they are in the database then: they
            // have their own writers, which may have saved since this was read.
            // `removed` is what turning scaling off took away, for the rollback.
            let removed: Bag = {};
            const kept = (value: unknown): boolean => isRecord(value) || Array.isArray(value);
            await AppScaling.changeSettings(machine, appName, (settings) => {
                const inDb = isRecord(settings.scaling) ? settings.scaling : {};
                if (data.mode === 'off') {
                    removed = Object.fromEntries(Object.entries({ lb: inDb.lb, elastic: inDb.elastic }).filter(([, v]) => kept(v)));
                    const { scaling: _gone, ...rest } = settings;

                    return rest;
                }
                settings.scaling = Object.fromEntries(
                    Object.entries({
                        ...scaling,
                        lb: kept(inDb.lb) ? inDb.lb : null,
                        elastic: kept(inDb.elastic) ? inDb.elastic : null,
                    }).filter(([, v]) => v !== null),
                );

                return settings;
            });
            // New machines join the project's network.
            if (moved) {
                const project = await AppNodes.project(machine, appName);
                if (project !== null) await (await AppNodes.network()).sync(project, user);
            }

            if (want !== running || moved) {
                const reason = data.mode === 'off'
                    ? ScalingReason.of('Scaling was turned off, so the app runs as one copy again.')
                    : data.mode === 'manual'
                        ? want === 1 ? ScalingReason.of('Set to 1 copy.') : ScalingReason.of('Set to :count copies.', { count: want })
                        : want === running
                            ? ScalingReason.of('The machines it runs on changed.')
                            : want < running
                                ? ScalingReason.of('Auto-scaling was set to :min to :max copies, fewer than run now.', { min: int(data.min), max: int(data.max) })
                                : ScalingReason.of('Auto-scaling was set to :min to :max copies, more than run now.', { min: int(data.min), max: int(data.max) });
                try {
                    job = await this.scale(machine, appName, running, want, user, 'manual', reason);
                } catch (e) {
                    if (!(e instanceof RuntimeException)) throw e;
                    // Back to the scaling it had. Load balancer and cloud worker
                    // settings saved since win; those this save took away (turning
                    // scaling off) come back as they were.
                    await AppScaling.changeSettings(machine, appName, (settings) => {
                        const inDb = isRecord(settings.scaling) ? settings.scaling : {};
                        const restored: Bag = old === null ? {} : { ...old };
                        for (const key of ['lb', 'elastic']) {
                            delete restored[key];
                            if (kept(inDb[key])) restored[key] = inDb[key];
                            else if (removed[key] !== undefined) restored[key] = removed[key];
                        }
                        if (Object.keys(restored).length === 0) {
                            const { scaling: _gone, ...rest } = settings;

                            return rest;
                        }
                        settings.scaling = restored;

                        return settings;
                    });
                    fail(e.message);
                }
            } else if (before.mode !== data.mode || data.mode === 'auto') {
                await AppScaling.record(machine, appName, 'manual', running, running, data.mode === 'off'
                    ? ScalingReason.of('Scaling was turned off.')
                    : data.mode === 'manual'
                        ? want === 1 ? ScalingReason.of('Set to 1 copy.') : ScalingReason.of('Set to :count copies.', { count: want })
                        : ScalingReason.of('Auto-scaling is on: :min to :max copies, aiming for :target% CPU a copy.', { min: int(data.min), max: int(data.max), target: int(data.cpu_target) }), null, null, user);
            }
            // Only once the save stands: a rejected one keeps its load balancer.
            if (data.mode === 'off') {
                await AppLoadBalancing.make().removeHeld(machine, appName, user);
            }
        } finally {
            await lbLock?.release();
        }

        return { setting: await AppScaling.setting(machine, appName), job };
    }

    /**
     * The Scaling tab's other machines: those copies can run on, what runs on each, and why
     * one can't be picked; also machines with copies, or picked before, that can't be any more.
     */
    private static async nodeProps(machine: Machine, appName: string, setting: ScalingSetting): Promise<{ inProject: boolean; nodes: Bag[] }> {
        const rows = new Map((await AppNodes.rows(machine, appName)).map((row) => [row.node_machine_id, row]));
        const candidates = await AppNodes.candidates(machine, appName);
        const candidateIds = candidates.map((node) => node.id);
        const extraIds = [...setting.nodes, ...rows.keys()].filter((id) => !candidateIds.includes(id));
        const extra = await Machine.query().where('workspace_id', machine.workspace_id).whereIn('id', extraIds).orderBy('name').get();
        const nodes: Bag[] = [];
        for (const node of [...candidates, ...extra]) {
            const row: AppRemote | undefined = rows.get(node.id);
            const reason = await AppNodes.unusable(machine, appName, node, candidateIds.includes(node.id));
            nodes.push({
                id: node.id,
                name: node.name,
                usable: reason === null,
                reason,
                copies: row === undefined || ['failed', 'lost'].includes(row.state) ? 0 : Math.trunc(row.replicas),
                state: row?.state ?? null,
                error: row?.error ?? null,
            });
        }

        return { inProject: (await AppNodes.project(machine, appName)) !== null, nodes };
    }

    /** What the app's Scaling tab shows. */
    static async props(machine: Machine, appName: string): Promise<Bag> {
        const spec = await AppDeploys.spec(machine, appName);
        const keys = await AppScaling.containers(machine, appName);
        const pending = await AppScaling.pending(machine, appName);
        const setting = await AppScaling.setting(machine, appName);
        const events = await AppScalingEvent.query().with('job', 'user')
            .where('machine_id', machine.id).where('service', appName)
            .latest('id').limit(50).get();

        const groups = await Autoscaler.groups(machine, appName);
        const at = now().getTimestamp();
        const total = await AppScaling.total(machine, appName);
        const traffic = await Autoscaler.traffic(machine, appName, total, at, setting.downCooldownSecs);
        const volumes = spec !== null && (Array.isArray(spec.volumes) || isRecord(spec.volumes)) ? valuesOf(spec.volumes) : [];
        const isCompose = spec !== null && !blank(spec.compose_file ?? null);

        return {
            setting: { ...setting, userId: null },
            running: total,
            here: await AppScaling.running(machine, appName),
            // Copies on other machines, once a daemon release runs them.
            ...(!blank(config('daemon.multi_server_since')) ? await AppScaling.nodeProps(machine, appName, setting) : {}),
            loadBalancer: await (await AppScaling.loadBalancing()).props(machine, appName),
            elastic: await (await AppScaling.elasticNodes()).props(machine, appName),
            changing: await AppNodes.busy(machine, appName),
            seen: keys.length,
            unavailable: await AppScaling.unavailable(machine, appName, spec),
            hasVolumes: volumes.length > 0,
            readOnlyVolumes: volumes.length > 0 && AppScaling.allVolumesReadOnly(volumes),
            isCompose,
            canScaleCompose: DaemonJobQueue.canScaleCompose(machine),
            composeServices: isCompose ? AppScaling.composeServices(machine, appName) : [],
            pending: pending === null ? null : { id: pending.id, replicas: (isRecord(pending.command) && isRecord(pending.command.job) ? pending.command.job.replicas : null) ?? null, state: pending.state },
            fits: AppScaling.fits(machine, appName, keys),
            perCopyMb: AppScaling.perCopyMb(machine, appName, keys),
            cpu: await Autoscaler.utilization(machine, appName, groups, at - 120),
            memory: await Autoscaler.memoryUtilization(machine, appName, groups, at - 120),
            rps: traffic.rps,
            p95: traffic.p95,
            max: await AppScaling.most(machine),
            events: await Promise.all(events.map(async (e) => {
                const eventJob = await e.related<DaemonJob | null>('job');
                const eventUser = await e.related<User | null>('user');
                const metrics = isRecord(e.metrics) ? (e.metrics as Bag) : {};
                const error = isRecord(eventJob?.error) ? (eventJob.error as Bag).message : null;

                return {
                    id: e.id,
                    action: e.action,
                    from: e.from_replicas,
                    to: e.to_replicas,
                    reason: ScalingReason.stored(e.reason_parts, e.reason).translated(),
                    cpu: isNumeric(metrics.cpu) ? Number(metrics.cpu) : null,
                    repeats: e.repeats,
                    jobId: e.daemon_job_id,
                    jobState: eventJob?.state ?? null,
                    jobError: typeof error === 'string' ? error : null,
                    by: eventUser?.name ?? null,
                    at: e.created_at?.toIso8601String() ?? null,
                    lastAt: e.updated_at?.toIso8601String() ?? null,
                };
            })),
            samplesEvery: ServiceSample.EVERY_SECONDS,
        };
    }
}
