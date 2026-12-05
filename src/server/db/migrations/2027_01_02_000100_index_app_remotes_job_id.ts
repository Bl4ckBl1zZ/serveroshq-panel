/**
 * Every finished daemon job looks up the copies waiting on it (AppNodes.jobFinished()), by
 * app_remotes.job_id. Upstream's database/migrations/2026_12_31_005700_index_app_remotes_job_id.php:
 * an install that ran that one under Laravel has the index already, so it's left as it is.
 */
import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { hasTable } from './alter';
import { dialectOf } from './dialect';

const INDEX = 'app_remotes_job_id_index';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function hasIndex(db: Kysely<any>): Promise<boolean> {
    const dialect = dialectOf(db);
    const found =
        dialect === 'sqlite'
            ? await sql<{ n: number }>`select count(*) as n from sqlite_master where type = 'index' and tbl_name = 'app_remotes' and name = ${INDEX}`.execute(db)
            : dialect === 'pgsql'
              ? await sql<{ n: number }>`select count(*)::int as n from pg_catalog.pg_indexes where schemaname = current_schema() and tablename = 'app_remotes' and indexname = ${INDEX}`.execute(db)
              : await sql<{ n: number }>`select count(*) as n from information_schema.statistics where table_schema = database() and table_name = 'app_remotes' and index_name = ${INDEX}`.execute(db);

    return Number(found.rows[0]?.n ?? 0) > 0;
}

export const indexAppRemotesJobId: Migration = {
    async up(db) {
        // Nothing to index without the table (a Laravel install's schema the baseline left alone always has it).
        if (!(await hasTable(db, 'app_remotes')) || (await hasIndex(db))) return;
        await db.schema.createIndex(INDEX).on('app_remotes').column('job_id').execute();
    },

    async down(db) {
        if (!(await hasTable(db, 'app_remotes')) || !(await hasIndex(db))) return;
        const drop = db.schema.dropIndex(INDEX);
        await (dialectOf(db) === 'mysql' ? drop.on('app_remotes') : drop).execute();
    },
};
