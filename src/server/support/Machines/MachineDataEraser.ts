/**
 * App\Support\Machines\MachineDataEraser (app/Support/Machines/MachineDataEraser.php): clears
 * what a machine has sent (logs, usage history, discovered services) while it stays connected.
 *
 *   await MachineDataEraser.make().start(machine, ['logs'], user);   // {queued, counts}
 *   MachineDataEraser.forFeature('discovery');                        // ['services']
 */
import { sql } from 'kysely';
import { connectionDb } from '@/server/db/connections';
import { Carbon } from '@/server/laravel/carbon';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { report } from '@/server/log';
import { DaemonJob } from '@/server/models/DaemonJob';
import { LogEntry } from '@/server/models/LogEntry';
import { Machine } from '@/server/models/Machine';
import { MachineSample } from '@/server/models/MachineSample';
import { ServiceSample } from '@/server/models/ServiceSample';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { LogBuffer } from '@/server/support/Logs/LogBuffer';
import { LogSkipRules } from '@/server/support/Logs/LogSkipRules';
import { LogStore } from '@/server/support/Logs/LogStore';
import { LogCounts } from '@/server/support/Logs/LogCounts';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';

type Bag = Record<string, unknown>;
export type Counts = Record<string, number>;
export interface StartResult {
    queued: boolean;
    counts: Counts;
}

const LOGS = 'logs';
const METRICS = 'metrics';
const SERVICES = 'services';

const FEATURES: Record<string, string[]> = {
    logs: [LOGS],
    log_skip: [LOGS],
    ip_masking: [LOGS],
    metrics: [METRICS],
    usage: [METRICS],
    telemetry: [METRICS],
    discovery: [SERVICES],
    inventory: [SERVICES],
    services: [SERVICES],
};

const DAY_MS = 86_400_000;

const isBag = (v: unknown): v is Bag => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : isBag(v) ? Object.values(v) : []);
const int = (v: unknown): number => {
    const n = Math.trunc(Number(v ?? 0));
    return Number.isFinite(n) ? n : 0;
};

/**
 * PHP catches QueryException|PDOException here: what a database driver threw (pg, mysql2,
 * better-sqlite3) or a failed connection to it. Anything else, like a TypeError, is a bug.
 */
export function isDatabaseError(e: unknown): boolean {
    if (!(e instanceof Error)) return false;
    const err = e as Error & { code?: unknown; severity?: unknown; sqlState?: unknown; syscall?: unknown };
    if (e.name === 'SqliteError') return true;
    if (typeof err.severity === 'string' && typeof err.code === 'string') return true;
    if (typeof err.sqlState === 'string') return true;
    if (typeof err.syscall === 'string') return true;
    return /^(Connection terminated|timeout exceeded when trying to connect|Client has encountered a connection error)/.test(e.message);
}

async function countsAggregate(connection: string, machineId: number, services: string[] | null, fn: 'min' | 'max'): Promise<number | null> {
    let query = connectionDb(connection).selectFrom('log_counts').where('machine_id', '=', machineId);
    if (services !== null) query = query.where('service', 'in', services);
    const row = (await query.select(sql`${sql.raw(fn)}(minute)`.as('v')).executeTakeFirst()) as { v: unknown } | undefined;
    return row?.v === null || row?.v === undefined ? null : int(row.v);
}

/** Deletes a machine's log_counts a day at a time. */
async function clearCounts(connection: string, machineId: number, services: string[] | null): Promise<void> {
    await LogCounts.forgetHours(machineId, services, connection);
    const first = await countsAggregate(connection, machineId, services, 'min');
    const last = await countsAggregate(connection, machineId, services, 'max');
    if (first === null || last === null) return;
    for (let from = first; from <= last; from += DAY_MS) {
        let query = connectionDb(connection).deleteFrom('log_counts').where('machine_id', '=', machineId);
        if (services !== null) query = query.where('service', 'in', services);
        await query.where('minute', '>=', from).where('minute', '<', Math.min(from + DAY_MS, last + 1)).execute();
    }
}

export class MachineDataEraser {
    static readonly phpClass = 'App\\Support\\Machines\\MachineDataEraser';

    static readonly LOGS = LOGS;
    static readonly METRICS = METRICS;
    static readonly SERVICES = SERVICES;
    static readonly KINDS: readonly string[] = [LOGS, METRICS, SERVICES];
    static readonly CHUNK = 2000;
    static readonly SYNC_LIMIT = 20_000;

    constructor(private readonly queue: DaemonJobQueue = DaemonJobQueue.make()) {}

    static make(): MachineDataEraser {
        return app.make<MachineDataEraser>(MachineDataEraser.phpClass, () => new MachineDataEraser());
    }

    static forFeature(feature: string): string[] {
        const kinds = FEATURES[feature];
        if (kinds === undefined) throw new RuntimeException(`No collected data is known for the feature “${feature}”.`);
        return [...kinds];
    }

    static async skippedServices(machine: Machine, rules: string[]): Promise<{ service: string; lines: number }[]> {
        if (rules.length === 0) return [];
        const matched: { service: string; lines: number }[] = [];
        for (const [service, lines] of Object.entries(await MachineDataEraser.storedServices(machine))) {
            if (rules.some((rule) => LogSkipRules.matchesService(rule, service))) {
                matched.push({ service, lines });
            }
        }
        matched.sort((a, b) => b.lines - a.lines || (a.service < b.service ? -1 : a.service > b.service ? 1 : 0));
        return matched;
    }

    static async storedLogLines(machine: Machine): Promise<number> {
        return (await MachineDataEraser.logSize(machine)).lines ?? 0;
    }

    async startServiceLogs(machine: Machine, services: string[], user: User | null = null): Promise<StartResult> {
        const stored = await MachineDataEraser.storedServices(machine);
        const estimate = services.reduce((sum, service) => sum + (Object.hasOwn(stored, service) ? stored[service] : 0), 0);

        if (estimate > MachineDataEraser.SYNC_LIMIT) {
            await MachineDataEraser.setStatus(machine, { state: 'queued', kinds: [LOGS], counts: { [LOGS]: estimate }, services });
            const { ClearMachineData } = await import('@/server/jobs/ClearMachineData');
            await ClearMachineData.dispatch(machine.id, [LOGS], user?.id ?? null, false, services);

            return { queued: true, counts: { [LOGS]: estimate } };
        }

        const counts = { [LOGS]: await this.clearServiceLogs(machine, services) };
        await MachineDataEraser.setStatus(machine, { state: 'done', kinds: [LOGS], counts, services });

        return { queued: false, counts };
    }

    async clear(machine: Machine, kinds: string[], user: User | null = null, rescan = true): Promise<Counts> {
        const counts: Counts = {};
        for (const kind of MachineDataEraser.only(kinds)) {
            counts[kind] = kind === LOGS ? await this.clearLogs(machine) : kind === METRICS ? await this.clearMetrics(machine) : await this.clearServices(machine, user, rescan);
        }
        return counts;
    }

    async start(machine: Machine, kinds: string[], user: User | null = null, rescan = true): Promise<StartResult> {
        const only = MachineDataEraser.only(kinds);
        const estimate = await this.estimate(machine, only);

        if (Object.values(estimate).reduce((a, b) => a + b, 0) > MachineDataEraser.SYNC_LIMIT) {
            await MachineDataEraser.setStatus(machine, { state: 'queued', kinds: only, counts: estimate });
            const { ClearMachineData } = await import('@/server/jobs/ClearMachineData');
            await ClearMachineData.dispatch(machine.id, only, user?.id ?? null, rescan);

            return { queued: true, counts: estimate };
        }

        const counts = await this.clear(machine, only, user, rescan);
        await MachineDataEraser.setStatus(machine, { state: 'done', kinds: only, counts });

        return { queued: false, counts };
    }

    async clearLogs(machine: Machine): Promise<number> {
        const connection = await LogStore.connection(machine.workspace_id);
        const entries = () => LogEntry.query().onConnection(connection).where('machine_id', machine.id);
        const upTo = int(await entries().max('id'));
        let deleted = 0;

        while (upTo > 0) {
            const ids = (await entries().where('id', '<=', upTo).orderBy('id').limit(MachineDataEraser.CHUNK).pluck<number>('id')).map(Number);
            if (ids.length === 0) break;
            deleted += await LogEntry.query().onConnection(connection).whereIn('id', ids).delete();
            if (ids.length < MachineDataEraser.CHUNK) break;
        }

        await clearCounts(connection, machine.id, null);

        return deleted + (await LogBuffer.forgetMachine(machine.workspace_id, machine.id));
    }

    async clearServiceLogs(machine: Machine, given: string[]): Promise<number> {
        const services = [...new Set(given)];
        if (services.length === 0) return 0;
        const connection = await LogStore.connection(machine.workspace_id);
        let deleted = 0;

        for (const service of services) {
            const lines = () => LogEntry.query().onConnection(connection).where('machine_id', machine.id).where('service', service);
            const upTo = int(await lines().max('id'));
            while (upTo > 0) {
                const ids = (await lines().where('id', '<=', upTo).orderBy('id').limit(MachineDataEraser.CHUNK).pluck<number>('id')).map(Number);
                if (ids.length === 0) break;
                deleted += await LogEntry.query().onConnection(connection).whereIn('id', ids).delete();
                if (ids.length < MachineDataEraser.CHUNK) break;
            }
        }

        await clearCounts(connection, machine.id, services);

        return deleted + (await LogBuffer.forgetServices(machine.workspace_id, machine.id, services));
    }

    async clearMetrics(machine: Machine): Promise<number> {
        let deleted = 0;
        for (const model of [MachineSample, ServiceSample] as const) {
            for (;;) {
                const ids = await (model as typeof MachineSample).query().where('machine_id', machine.id).limit(MachineDataEraser.CHUNK).pluck<number>('id');
                if (ids.length === 0) break;
                deleted += await (model as typeof MachineSample).query().whereIn('id', ids).delete();
            }
        }
        return deleted;
    }

    async clearServices(machine: Machine, user: User | null = null, rescan = true): Promise<number> {
        const inventory = machine.inventory as unknown;
        let removed = 0;

        if (isBag(inventory) || Array.isArray(inventory)) {
            const services = list(isBag(inventory) ? inventory.services : null).filter(isBag);
            const kept: Bag[] = [];
            for (const service of services) {
                if (await MachineDataEraser.setUp(machine, service)) kept.push(service);
            }
            removed = services.length - kept.length;
            const keys = new Set(kept.map((service) => service.key).filter((key): key is string => typeof key === 'string'));
            const stats = Object.fromEntries(Object.entries((machine.service_stats ?? {}) as Bag).filter(([key]) => keys.has(key)));

            await machine
                .forceFill({
                    inventory: { scanned_at: null, complete: false, services: kept, listeners: [] },
                    inventory_scanned_at: null,
                    service_stats: Object.keys(stats).length > 0 ? stats : null,
                    services_count: ServiceLabels.shownCount(machine, kept),
                })
                .save();
        }

        if (rescan) {
            await this.rescan(machine, user);
        }

        return removed;
    }

    async estimate(machine: Machine, kinds: string[]): Promise<Counts> {
        const estimate: Counts = {};
        for (const kind of MachineDataEraser.only(kinds)) {
            estimate[kind] =
                kind === LOGS
                    ? ((await MachineDataEraser.logSize(machine)).lines ?? 0)
                    : kind === METRICS
                      ? await MachineDataEraser.metricRows(machine)
                      : (await MachineDataEraser.discovered(machine)).length;
        }
        return estimate;
    }

    async summary(machine: Machine): Promise<{
        logs: { lines: number | null; since: string | null; unavailable: boolean };
        metrics: { readings: number; since: string | null };
        services: { discovered: number; kept: number; scannedAt: string | null };
        status: Bag | null;
    }> {
        const firsts = [await MachineSample.query().where('machine_id', machine.id).min('ts'), await ServiceSample.query().where('machine_id', machine.id).min('ts')]
            .filter((ts) => ts !== null && ts !== undefined)
            .map(int);
        const samplesSince = firsts.length === 0 ? null : Math.min(...firsts);
        const inventory = (isBag(machine.inventory) ? machine.inventory : {}) as Bag;
        const scannedAt = inventory.scanned_at;
        const discovered = (await MachineDataEraser.discovered(machine)).length;
        const services = Array.isArray(inventory.services) || isBag(inventory.services) ? list(inventory.services).length : 0;

        return {
            logs: await MachineDataEraser.logSize(machine),
            metrics: {
                readings: await MachineDataEraser.metricRows(machine),
                since: samplesSince === null ? null : Carbon.createFromTimestamp(samplesSince).toIso8601String(),
            },
            services: {
                discovered,
                kept: services - discovered,
                scannedAt: typeof scannedAt === 'number' && Number.isInteger(scannedAt) ? Carbon.createFromTimestamp(scannedAt).toIso8601String() : null,
            },
            status: await MachineDataEraser.status(machine),
        };
    }

    static async status(machine: Machine | number): Promise<Bag | null> {
        const status = await Cache.get(MachineDataEraser.statusKey(machine));
        return isBag(status) || Array.isArray(status) ? (status as Bag) : null;
    }

    static async setStatus(machine: Machine | number, status: Bag): Promise<void> {
        await Cache.put(MachineDataEraser.statusKey(machine), { ...status, at: now().toIso8601String() }, now().addDay());
    }

    static activityMeta(counts: Counts, queued: boolean): Bag {
        return { ...counts, ...(queued ? { queued: true } : {}) };
    }

    static only(kinds: unknown[]): string[] {
        const given = new Set(kinds.map(String));
        return MachineDataEraser.KINDS.filter((kind) => given.has(kind));
    }

    static async setUp(machine: Machine, service: Bag): Promise<boolean> {
        const details = isBag(service.details) ? service.details : {};
        if (details.managed === 'true') return true;
        const release = AppReleases.parse(typeof service.name === 'string' ? service.name : null);

        return release !== null && Object.hasOwn(await AppReleases.live(machine), release.app);
    }

    private static async discovered(machine: Machine): Promise<Bag[]> {
        const inventory = isBag(machine.inventory) ? (machine.inventory as Bag) : {};
        const services = list(Array.isArray(inventory.services) || isBag(inventory.services) ? inventory.services : []);
        const out: Bag[] = [];
        for (const service of services) {
            if (isBag(service) && !(await MachineDataEraser.setUp(machine, service))) out.push(service);
        }
        return out;
    }

    private static async logSize(machine: Machine): Promise<{ lines: number | null; since: string | null; unavailable: boolean }> {
        let lines: number;
        let since: number | null;
        try {
            const db = await LogStore.counts(machine.workspace_id);
            const row = (await db
                .selectFrom('log_counts')
                .where('machine_id', '=', machine.id)
                .select([sql`sum(n)`.as('lines'), sql`min(minute)`.as('since')])
                .executeTakeFirst()) as { lines: unknown; since: unknown } | undefined;
            lines = int(row?.lines);
            since = row?.since === null || row?.since === undefined ? null : int(row.since);
        } catch (e) {
            if (!isDatabaseError(e)) throw e;
            return { lines: null, since: null, unavailable: true };
        }

        return { lines, since: since === null ? null : Carbon.createFromTimestampMs(since).toIso8601String(), unavailable: false };
    }

    private static async storedServices(machine: Machine): Promise<Record<string, number>> {
        try {
            const db = await LogStore.counts(machine.workspace_id);
            const rows = (await db
                .selectFrom('log_counts')
                .where('machine_id', '=', machine.id)
                .groupBy('service')
                .select(['service', sql`sum(n)`.as('total')])
                .execute()) as { service: unknown; total: unknown }[];
            const out: Record<string, number> = {};
            for (const row of rows) {
                const total = int(row.total);
                if (total > 0) out[String(row.service)] = total;
            }
            return out;
        } catch (e) {
            if (!isDatabaseError(e)) throw e;
            return {};
        }
    }

    private static async metricRows(machine: Machine): Promise<number> {
        return (await MachineSample.query().where('machine_id', machine.id).count()) + (await ServiceSample.query().where('machine_id', machine.id).count());
    }

    private async rescan(machine: Machine, given: User | null): Promise<void> {
        const user = given ?? (await (await machine.related<Workspace | null>('workspace'))?.related<User | null>('owner')) ?? null;
        if (user === null || (await this.queue.unavailable(machine)) !== null) {
            await machine.forceFill({ rescan_wanted_at: now() }).save();
            return;
        }

        const running = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('kind', 'discover')
            .whereIn('state', ['queued', 'running'])
            .where('created_at', '>', now().subMinutes(2))
            .exists();
        if (running) return;

        try {
            await this.queue.queue(machine, user, 'discover', { type: 'discover' }, null, 120);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            report(e);
            await machine.forceFill({ rescan_wanted_at: now() }).save();
        }
    }

    private static statusKey(machine: Machine | number): string {
        return 'machine-data-clear:' + (machine instanceof Machine ? machine.id : machine);
    }
}
