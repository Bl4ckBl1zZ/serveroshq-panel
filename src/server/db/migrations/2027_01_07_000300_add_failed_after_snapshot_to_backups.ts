/**
 * database/migrations/2026_12_31_010900_add_failed_after_snapshot_to_backups.php: a failed run
 * that may have left a snapshot on the machine. One refused, or failing before its snapshot,
 * left nothing to count.
 *
 *   $table->boolean('failed_after_snapshot')->default(false)->after('state');
 *
 * Existing failed backups are marked from their stored jobs, as the PHP migration does: a job
 * that wasn't refused and didn't fail in a phase before its snapshot, or a job that's gone
 * (without it there's no telling, so it counts).
 *
 * An install that ran the PHP migration already has the column, so it is left alone. MySQL puts
 * it after `state`; SQLite and PostgreSQL add it at the end.
 */
import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumnAfter, dropColumns, hasColumn, hasTable } from './alter';
import { BACKUPS_FAILED_AFTER_SNAPSHOT as column } from './laterColumns';

/** The phases BackupRunner::BEFORE_SNAPSHOT names, spelled out as the PHP migration does. */
const BEFORE_SNAPSHOT = ['queue', 'backup', 'prepare', 'disk', 'dump', 'checksum'];

function phaseOf(error: unknown): unknown {
    if (typeof error !== 'string') return null;
    try {
        const decoded: unknown = JSON.parse(error);

        return decoded !== null && typeof decoded === 'object' && !Array.isArray(decoded) ? ((decoded as Record<string, unknown>).phase ?? null) : null;
    } catch {
        return null;
    }
}

export const addFailedAfterSnapshotToBackups: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'backups')) || (await hasColumn(db, 'backups', column.name))) return;
        await addColumnAfter(db, 'backups', column, 'state');

        // chunkById(500)
        let last = 0;
        for (;;) {
            const backups = (await db
                .selectFrom('backups')
                .select(['id', 'daemon_job_id'])
                .where('state', '=', 'failed')
                .where('daemon_job_id', 'is not', null)
                .where('id', '>', last)
                .orderBy('id')
                .limit(500)
                .execute()) as { id: number | string; daemon_job_id: string }[];
            if (backups.length === 0) break;
            last = Number(backups[backups.length - 1].id);

            const rows = (await db
                .selectFrom('daemon_jobs')
                .select(['id', 'state', 'error'])
                .where(
                    'id',
                    'in',
                    backups.map((b) => b.daemon_job_id),
                )
                .execute()) as { id: string; state: string; error: unknown }[];
            const jobs = new Map(rows.map((row) => [String(row.id), row] as const));

            const after = backups
                .filter((backup) => {
                    const job = jobs.get(String(backup.daemon_job_id));

                    return job === undefined || (job.state !== 'refused' && !BEFORE_SNAPSHOT.includes(String(phaseOf(job.error))));
                })
                .map((backup) => backup.id);
            if (after.length > 0) {
                await db.updateTable('backups').set({ failed_after_snapshot: sql`true` }).where('id', 'in', after).execute();
            }
        }
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        if (await hasColumn(db, 'backups', column.name)) await dropColumns(db, 'backups', [column.name]);
    },
};
