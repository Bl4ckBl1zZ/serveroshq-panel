/**
 * App\Support\Logs\LogVolume (app/Support/Logs/LogVolume.php): the admin's view of who sends
 * the most log lines to our store in the last day. Workspaces with their own store are only
 * counted, never read.
 */
import { sql } from 'kysely';
import { connectionDb, connectionDriver } from '@/server/db/connections';
import { now } from '@/server/laravel/clock';
import { Workspace } from '@/server/models/Workspace';
import { WorkspaceLogStore } from '@/server/models/WorkspaceLogStore';
import { LogQuota } from './LogQuota';
import { LogCounts } from './LogCounts';
import { LogStore } from './LogStore';

export interface VolumeRow {
    id: number;
    name: string;
    plan: string | null;
    lines: number;
    top: string | null;
    topLines: number;
    limit: number;
    kept: number;
    dropped: number;
}

export class LogVolume {
    static async summary(limit = 15): Promise<{ bytes: number | null; ownStorage: number; rows: VolumeRow[] }> {
        const since = Math.trunc(now().subDay().getTimestamp() * 1000);
        const own: number[] = [];
        for (const store of await WorkspaceLogStore.query().with('workspace').where('enabled', true).get()) {
            const workspace = await store.related<Workspace | null>('workspace');
            if (workspace?.hasOwnLogStorage()) own.push(store.workspace_id);
        }

        const byWorkspace = new Map<number, Map<string, number>>();
        const sum = async (column: 'minute' | 'hour', from: number, until?: number) => {
            const table = column === 'minute' ? 'log_counts' : 'log_count_hours';
            let query = connectionDb(LogStore.ours()).selectFrom(table)
                .innerJoin('machines', 'machines.id', `${table}.machine_id`)
                .where(`${table}.${column}`, '>=', from);
            if (until !== undefined) query = query.where(`${table}.${column}`, '<', until);
            if (own.length > 0) query = query.where('machines.workspace_id', 'not in', own);
            const rows = await query.groupBy(['machines.workspace_id', `${table}.service`])
                .select(['machines.workspace_id', `${table}.service`, sql`sum(n)`.as('line_count')]).execute();
            for (const row of rows) {
                const id = Number(row.workspace_id);
                const services = byWorkspace.get(id) ?? new Map<string, number>();
                services.set(row.service, (services.get(row.service) ?? 0) + Number(row.line_count));
                byWorkspace.set(id, services);
            }
        };
        const firstHour = Math.ceil(since / LogCounts.HOUR) * LogCounts.HOUR;
        const until = await LogCounts.hoursUntil();
        if (until !== null && until > firstHour) {
            await sum('minute', since, firstHour);
            await sum('hour', firstHour, until);
            await sum('minute', until);
        } else await sum('minute', since);

        const totals = [...byWorkspace.entries()]
            .map(([id, services]) => [id, [...services.values()].reduce((t, n) => t + n, 0)] as const)
            .sort((a, b) => b[1] - a[1])
            .slice(0, limit);
        const workspaces = new Map((await Workspace.query().whereIn('id', totals.map(([id]) => id)).get()).map((w) => [w.id, w]));

        const out: VolumeRow[] = [];
        const today = await LogQuota.todayFor([...workspaces.keys()]);
        for (const [id, lines] of totals) {
            const workspace = workspaces.get(id);
            if (workspace === undefined) continue;
            const top = [...byWorkspace.get(id)!].sort((a, b) => b[1] - a[1])[0];
            out.push({
                id: workspace.id,
                name: workspace.name,
                plan: workspace.effectivePlan() ?? null,
                lines,
                top: top[0],
                topLines: top[1],
                limit: workspace.logLinesPerDay(),
                ...today[id],
            });
        }

        return { bytes: await LogVolume.bytes(), ownStorage: own.length, rows: out };
    }

    private static async bytes(): Promise<number | null> {
        if (connectionDriver(LogStore.ours()) !== 'pgsql') return null;
        const row = (await sql<{ size: unknown }>`select pg_total_relation_size('log_entries') as size`.execute(connectionDb(LogStore.ours()))).rows[0];

        return Math.trunc(Number(row?.size ?? 0));
    }
}
