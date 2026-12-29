/**
 * App\Http\Controllers\LogController (app/Http/Controllers/LogController.php).
 *
 *   index     GET     {workspace}/logs           workspace.logs.index     (workspace/Logs)
 *   feed      GET     {workspace}/logs/feed      workspace.logs.feed
 *   deletion  GET     {workspace}/logs/deletion  workspace.logs.deletion
 *   destroy   DELETE  {workspace}/logs           workspace.logs.destroy   #[Audited]
 *
 * Lines are read from the workspace's log store (ours or its own). A database error on the
 * workspace's own store (PHP's QueryException|PDOException) marks it unreachable; on ours it
 * is thrown.
 */
import { sql } from 'kysely';
import { Gate } from '@/server/auth/gate';
import { connectionDb } from '@/server/db/connections';
import { now } from '@/server/laravel/clock';
import { Rule } from '@/server/laravel/validation';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { Activity } from '@/server/models/Activity';
import { LogEntry } from '@/server/models/LogEntry';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceLogStore } from '@/server/models/WorkspaceLogStore';
import type { Builder } from '@/server/orm/Builder';
import { DeleteLogLines } from '@/server/jobs/DeleteLogLines';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { spaceship } from '@/server/support/Integrations/cloud';
import { LogCounts, type Histogram } from '@/server/support/Logs/LogCounts';
import { escapeLike, LogDeletion, type Scope } from '@/server/support/Logs/LogDeletion';
import { LogQuota } from '@/server/support/Logs/LogQuota';
import { LogStore } from '@/server/support/Logs/LogStore';
import { LogTextSearch } from '@/server/support/Logs/LogTextSearch';
import { StatusReport } from '@/server/support/StatusPages/StatusReport';
import { Inertia, inertia } from '../inertia';
import { abort, HttpException, HttpResponseException, json, type JsonResponse } from '../responses';
import type { Handler } from '../types';
import type { Request } from '../Request';

export const audit: ControllerAudit = { destroy: Audited };

export const PAGE = 200;
export const FOLLOW_LIMIT = 500;
export const CONTEXT = 40;
export const RANGES: Record<string, number> = { '15m': 15, '1h': 60, '6h': 360, '24h': 1440, '7d': 10080 };

export interface Filters {
    machine: number | null;
    service: string | null;
    level: string | null;
    q: string | null;
    range: string | null;
}

interface StoreState {
    external: boolean;
    status: string;
    error: string | null;
}

/** PHP catches QueryException|PDOException: anything the database threw, not an HTTP answer or a validation error. */
export function isDatabaseError(e: unknown): boolean {
    return !(e instanceof HttpException || e instanceof HttpResponseException || e instanceof ValidationException);
}

const phpTrim = (s: string) => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

export const index: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machines = await workspace.machines().orderBy('name').get();
    const filters = await readFilters(req, machines);
    const connection = await LogStore.connection(workspace);
    const external = await LogStore.isExternal(workspace);

    let read: Promise<{ lines: LogEntry[]; searchedTo: number | null; services: ServiceOption[]; shipping: boolean; store: StoreState }> | null = null;
    const load = () =>
        (read ??= (async () => {
            let store: StoreState = { external, status: 'ok', error: null };
            let lines: LogEntry[];
            let searchedTo: number | null = null;
            let services: ServiceOption[];
            let shipping: boolean;
            try {
                [lines, searchedTo] = await newest(connection, machines, filters, PAGE + 1);
                services = await servicesOf(machines, connection);
                shipping = await LogEntry.query()
                    .onConnection(connection)
                    .whereIn('machine_id', machines.map((m) => m.id))
                    .exists();
                if (store.external) await answered(workspace);
            } catch (e) {
                if (!isDatabaseError(e)) throw e;
                store = await unreachable(workspace, e);
                lines = [];
                services = await servicesOf(machines, null);
                shipping = true;
            }

            return { lines, searchedTo, services, shipping, store };
        })());

    return inertia('workspace/Logs', {
        workspace: await workspace.toPageProps(),
        machines: machines.map((machine) => ({ id: machine.id, name: machine.name })),
        services: async () => (await load()).services,
        filters,
        lines: async () =>
            (await load()).lines
                .slice(0, PAGE)
                .reverse()
                .map((line) => line.toPageProps()),
        hasOlder: async () => (await load()).lines.length > PAGE || (await load()).searchedTo !== null,
        searchedTo: async () => (await load()).searchedTo,
        retentionDays: workspace.logRetentionDays(),
        quota: await LogQuota.today(workspace),
        canDelete: await Gate.allows('manageMachines', workspace),
        shipping: async () => (await load()).shipping,
        logStore: async () => (await load()).store,
        histogram: Inertia.defer(async () => histogram(workspace, connection, machines, filters, !external || (await load()).store.status === 'ok')),
    });
};

export const feed: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machines = await workspace.machines().select('machines.id').get();
    const cursor = await req.validate({
        after: ['nullable', 'integer', 'min:0'],
        before: ['nullable', 'integer', 'min:1'],
        around: ['nullable', 'integer', 'min:1'],
    });
    const filters = cursor.around !== undefined && cursor.around !== null ? null : await readFilters(req, machines);

    try {
        return await lines(workspace, machines, cursor, filters);
    } catch (e) {
        if (!isDatabaseError(e)) throw e;
        return unavailable(workspace, e);
    }
};

async function lines(workspace: Workspace, machines: Machine[], cursor: Record<string, unknown>, filters: Filters | null): Promise<JsonResponse> {
    const connection = await LogStore.connection(workspace);

    if (filters === null) return around(connection, machines, Math.trunc(Number(cursor.around)));

    if (cursor.before !== undefined && cursor.before !== null) {
        const [found, searchedTo] = await newest(connection, machines, filters, PAGE + 1, Math.trunc(Number(cursor.before)));

        return json({
            lines: found
                .slice(0, PAGE)
                .reverse()
                .map((line) => line.toPageProps()),
            hasOlder: found.length > PAGE || searchedTo !== null,
            searchedTo,
        });
    }

    const [found] = await newest(connection, machines, filters, FOLLOW_LIMIT + 1, null, Math.trunc(Number(cursor.after ?? 0)));

    return json({
        lines: found
            .slice(0, FOLLOW_LIMIT)
            .reverse()
            .map((line) => line.toPageProps()),
        skipped: found.length > FOLLOW_LIMIT,
    });
}

export const deletion: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    const machines = await workspace.machines().get();
    const filters = await readFilters(req, machines);
    const since = filters.range !== null ? now().subMinutes(RANGES[filters.range]).getTimestampMs() : null;
    const [machineIds, scope] = await deletionScope(req, machines, filters, since);
    const connection = await LogStore.connection(workspace);

    let upTo: number;
    let count: number;
    try {
        upTo = Math.trunc(Number((await LogEntry.query().onConnection(connection).max('id')) ?? 0));
        count = await LogDeletion.count(machineIds, scope, upTo, connection);
    } catch (e) {
        if (!isDatabaseError(e)) throw e;
        return unavailable(workspace, e);
    }

    return json({ count, upTo, since });
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    const machines = await workspace.machines().get();
    const filters = await readFilters(req, machines);
    const pinned = await req.validate({
        up_to: ['required', 'integer', 'min:0'],
        since: [Rule.requiredIf(filters.range !== null), 'nullable', 'integer', 'min:0'],
    });
    const [machineIds, scope] = await deletionScope(req, machines, filters, filters.range !== null ? Math.trunc(Number(pinned.since)) : null);
    const upTo = Math.trunc(Number(pinned.up_to));
    const connection = await LogStore.connection(workspace);

    let count: number;
    let queued: boolean;
    try {
        count = await LogDeletion.count(machineIds, scope, upTo, connection);
        if (count === 0) {
            AuditContext.nothingChanged();

            return json({ deleted: 0, queued: false });
        }

        queued = count > LogDeletion.SYNC_LIMIT;
        if (queued) {
            await DeleteLogLines.dispatch(workspace.id, machineIds, scope, upTo);
        } else {
            await LogDeletion.run(machineIds, scope, upTo, connection);
        }
    } catch (e) {
        if (!isDatabaseError(e)) throw e;
        AuditContext.nothingChanged();

        return unavailable(workspace, e);
    }

    const machine = machineIds.length === 1 ? (machines.find((m) => m.id === machineIds[0]) ?? null) : null;
    const meta: Record<string, unknown> = {
        count,
        selected: scope.ids !== null ? scope.ids.length : null,
        service: scope.ids === null ? filters.service : null,
        level: scope.ids === null ? filters.level : null,
        range: scope.ids === null ? filters.range : null,
        search: scope.ids === null && filters.q !== null ? true : null,
        queued: queued ? true : null,
    };
    await Activity.record(
        workspace,
        'service.logs_delete',
        machine?.name ?? null,
        machine,
        null,
        Object.fromEntries(Object.entries(meta).filter(([, value]) => value !== null)),
    );

    return json({ deleted: count, queued });
};

async function deletionScope(req: Request, machines: Machine[], filters: Filters, since: number | null): Promise<[number[], Scope]> {
    const data = await req.validate({
        ids: ['nullable', 'array', `max:${FOLLOW_LIMIT}`],
        'ids.*': ['integer', 'min:1'],
    });
    const given = Array.isArray(data.ids) ? data.ids : data.ids && typeof data.ids === 'object' ? Object.values(data.ids as Record<string, unknown>) : [];
    const ids = [...new Set(given.map((id) => Math.trunc(Number(id))))];

    if (ids.length === 0 && filters.range === null && filters.service === null) {
        throw ValidationException.withMessages({ scope: 'Pick a time range or a service first, so a delete can’t take every line at once.' });
    }

    const machineIds = filters.machine !== null && ids.length === 0 ? [filters.machine] : machines.map((machine) => machine.id);

    return [
        machineIds,
        {
            service: filters.service,
            level: filters.level,
            q: filters.q,
            since,
            ids: ids.length === 0 ? null : ids,
        },
    ];
}

async function around(connection: string, machines: Machine[], id: number): Promise<JsonResponse> {
    const line = await LogEntry.query()
        .onConnection(connection)
        .whereIn('machine_id', machines.map((m) => m.id))
        .find(id);
    if (line === null) abort(404);

    const same = () => LogEntry.query().onConnection(connection).where('machine_id', line.machine_id).where('service', line.service);

    const before = (await same().where('id', '<', line.id).orderByDesc('id').limit(CONTEXT).get()).reverse();
    const after = await same().where('id', '>', line.id).orderBy('id').limit(CONTEXT).get();

    return json({ lines: [...before, line, ...after].map((l) => l.toPageProps()) });
}

export async function readFilters(req: Request, machines: Machine[]): Promise<Filters> {
    const data = await req.validate({
        machine: ['nullable', 'integer', Rule.in(machines.map((m) => m.id))],
        service: ['nullable', 'string', 'max:200'],
        level: ['nullable', Rule.in(['error', 'warn'])],
        q: ['nullable', 'string', 'max:200'],
        range: ['nullable', Rule.in(Object.keys(RANGES))],
    });

    const q = typeof data.q === 'string' ? phpTrim(data.q) : null;

    return {
        machine: data.machine !== undefined && data.machine !== null ? Math.trunc(Number(data.machine)) : null,
        service: (data.service as string | null | undefined) ?? null,
        level: (data.level as string | null | undefined) ?? null,
        q: q !== null && q !== '' ? q : null,
        range: (data.range as string | null | undefined) ?? null,
    };
}

async function newest(connection: string, machines: Machine[], filters: Filters, limit: number, before: number | null = null, after: number | null = null): Promise<[LogEntry[], number | null]> {
    const ids = filters.machine !== null ? [filters.machine] : machines.map((machine) => machine.id);
    const floor = filters.range ? await LogTextSearch.floor(connection, now().subMinutes(RANGES[filters.range]).getTimestampMs()) : 0;
    if (floor === null || !ids.length) return [[], null];
    const page = async (lower: number, upper: number | null, need: number) => {
        let found: LogEntry[] = [];
        for (const id of ids) {
            // Once there are enough lines, another machine's only count if they're newer than the oldest of them.
            const least = need > 0 && found.length === need ? Math.max(lower, found[need - 1].id + 1) : lower;
            const query = queryFor(connection, id, filters).where('id', '>=', least);
            if (upper !== null) query.where('id', '<', upper);
            if (after !== null) query.where('id', '>', after);
            const more = await query.orderByDesc('id').limit(need).get();
            if (more.length > 0) found = [...found, ...more].sort((a, b) => b.id - a.id).slice(0, need);
        }
        return found;
    };
    if (after === null && (filters.q || filters.level)) return LogTextSearch.newest(connection, page, limit, before, floor);
    return [await page(floor, before, limit), null];
}

function queryFor(connection: string, machineId: number, filters: Filters): Builder<LogEntry> {
    const query = LogEntry.query().onConnection(connection).where('machine_id', machineId);
    if (filters.service) query.where('service', filters.service);
    if (filters.level) query.whereIn('level', filters.level === 'error' ? ['error'] : ['error', 'warn']);
    if (filters.range) query.where('logged_at', '>=', now().subMinutes(RANGES[filters.range]).getTimestampMs());
    if (filters.q) query.whereLike('message', `%${escapeLike(filters.q)}%`);

    return query;
}

async function loggedServices(connection: string, machineId: number): Promise<string[]> {
    const result = await sql<{ service: unknown }>`with recursive found(service, depth) as (
                select min(service), 1 from log_entries where machine_id = ${machineId}
                union all
                select (select min(service) from log_entries where machine_id = ${machineId} and service > found.service), depth + 1
                from found where found.service is not null and depth < 500
            )
            select service from found where service is not null`.execute(connectionDb(connection));

    return result.rows.map((row) => String(row.service ?? ''));
}

export interface ServiceOption {
    machineId: number;
    name: string;
    label: string;
}

async function servicesOf(machines: Machine[], connection: string | null): Promise<ServiceOption[]> {
    const services = new Map<string, [number, string]>();

    for (const machine of machines) {
        const inventory = (machine.inventory ?? null) as { services?: unknown } | null;
        for (const service of Array.isArray(inventory?.services) ? inventory.services : []) {
            if (service !== null && typeof service === 'object' && typeof service.name === 'string' && /^(docker|systemd):/.test(String(service.key ?? ''))) {
                services.set(`${machine.id}|${service.name}`, [machine.id, service.name]);
            }
        }
    }

    for (const machine of connection === null ? [] : machines) {
        for (const service of await loggedServices(connection!, machine.id)) services.set(`${machine.id}|${service}`, [machine.id, service]);
    }

    const list = [...services.values()].map(([machineId, name]) => ({ machineId, name, label: StatusReport.friendlyName(name) }));
    list.sort((a, b) => spaceship([a.machineId, a.label], [b.machineId, b.label]));

    return list;
}

async function histogram(workspace: Workspace, connection: string, machines: Machine[], filters: Filters, reachable: boolean): Promise<Histogram> {
    const minutes = RANGES[filters.range ?? '1h'];
    const ids = filters.machine !== null ? [filters.machine] : machines.map((machine) => machine.id);

    if (reachable) {
        try {
            return await LogCounts.histogram(ids, minutes, filters.service, filters.level, connection);
        } catch (e) {
            if (!isDatabaseError(e)) throw e;
            await unreachable(workspace, e);
        }
    }

    return LogCounts.histogram([], minutes);
}

async function answered(workspace: Workspace): Promise<void> {
    if (await WorkspaceLogStore.query().where('workspace_id', workspace.id).where('status', '!=', 'ok').exists()) {
        await LogStore.markOk(workspace);
    }
}

async function unreachable(workspace: Workspace, e: unknown): Promise<StoreState> {
    if (!(await LogStore.isExternal(workspace))) throw e;
    await LogStore.markUnreachable(workspace, e);

    return { external: true, status: 'unreachable', error: LogStore.reason(e) };
}

async function unavailable(workspace: Workspace, e: unknown): Promise<JsonResponse> {
    await unreachable(workspace, e);

    return json({ message: 'Can’t reach your log database right now. Try again in a minute.' }, 503);
}
