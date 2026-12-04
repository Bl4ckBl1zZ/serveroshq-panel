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

        let query = connectionDb(LogStore.ours())
            .selectFrom('log_counts')
            .innerJoin('machines', 'machines.id', 'log_counts.machine_id')
            .where('log_counts.minute', '>=', since);
        if (own.length > 0) query = query.where('machines.workspace_id', 'not in', own);
        const rows = (await query
            .groupBy(['machines.workspace_id', 'log_counts.service'])
            .select(['machines.workspace_id', 'log_counts.service', sql`sum(log_counts.n)`.as('line_count')])
            .execute()) as { workspace_id: unknown; service: string; line_count: unknown }[];

        const byWorkspace = new Map<number, { service: string; line_count: number }[]>();
        for (const row of rows) {
            const id = Math.trunc(Number(row.workspace_id));
            byWorkspace.set(id, [...(byWorkspace.get(id) ?? []), { service: row.service, line_count: Math.trunc(Number(row.line_count)) }]);
        }

        const totals = [...byWorkspace.entries()]
            .map(([id, services]) => [id, services.reduce((t, s) => t + s.line_count, 0)] as const)
            .sort((a, b) => b[1] - a[1])
            .slice(0, limit);
        const workspaces = new Map((await Workspace.query().whereIn('id', totals.map(([id]) => id)).get()).map((w) => [w.id, w]));

        const out: VolumeRow[] = [];
        for (const [id, lines] of totals) {
            const workspace = workspaces.get(id);
            if (workspace === undefined) continue;
            const top = [...(byWorkspace.get(id) ?? [])].sort((a, b) => b.line_count - a.line_count)[0] ?? null;
            const today = await LogQuota.today(workspace);
            out.push({
                id: workspace.id,
                name: workspace.name,
                plan: workspace.effectivePlan() ?? null,
                lines,
                top: top?.service ?? null,
                topLines: top?.line_count ?? 0,
                limit: today.limit,
                kept: today.kept,
                dropped: today.dropped,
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
