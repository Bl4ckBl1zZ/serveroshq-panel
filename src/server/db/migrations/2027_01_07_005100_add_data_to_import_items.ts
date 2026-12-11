/**
 * database/migrations/2026_12_31_005100_add_data_to_import_items.php: where copying a moved
 * database's data from Dokploy stands.
 *
 *   import_items.data_state     adopting, copying, copied, failed or skipped
 *   import_items.data_job_id    the job copying its data (adopting Dokploy's container first), indexed
 *   import_items.data_note      what the copy said: its row check, or why it failed
 *   import_items.data_at        when its data last copied
 *   import_items.data_adopted   the Dokploy container ServerOS adopted to copy from, until the
 *                               machine says it let go of it
 *
 * An install that ran the PHP migration already has them, so they're left alone where they
 * exist (and a database without the table is left alone, as the other migrations after the
 * baseline do). Laravel puts them after `error` on MySQL; here they go at the end of the table.
 */
import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn, hasTable } from './alter';
import { dialectOf } from './dialect';
import { IMPORT_ITEMS_DATA } from './laterColumns';

const INDEX = 'import_items_data_job_id_index';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function hasIndex(db: Kysely<any>): Promise<boolean> {
    const dialect = dialectOf(db);
    const found =
        dialect === 'sqlite'
            ? await sql<{ n: number }>`select count(*) as n from sqlite_master where type = 'index' and tbl_name = 'import_items' and name = ${INDEX}`.execute(db)
            : dialect === 'pgsql'
              ? await sql<{ n: number }>`select count(*)::int as n from pg_catalog.pg_indexes where schemaname = current_schema() and tablename = 'import_items' and indexname = ${INDEX}`.execute(db)
              : await sql<{ n: number }>`select count(*) as n from information_schema.statistics where table_schema = database() and table_name = 'import_items' and index_name = ${INDEX}`.execute(db);

    return Number(found.rows[0]?.n ?? 0) > 0;
}

export const addDataToImportItems: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'import_items'))) return;
        for (const column of IMPORT_ITEMS_DATA) {
            if (!(await hasColumn(db, 'import_items', column.name))) await addColumns(db, 'import_items', [column]);
        }
        if (!(await hasIndex(db))) await db.schema.createIndex(INDEX).on('import_items').column('data_job_id').execute();
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'import_items'))) return;
        if (await hasIndex(db)) {
            const drop = db.schema.dropIndex(INDEX);
            await (dialectOf(db) === 'mysql' ? drop.on('import_items') : drop).execute();
        }
        for (const column of IMPORT_ITEMS_DATA) {
            if (await hasColumn(db, 'import_items', column.name)) await dropColumns(db, 'import_items', [column.name]);
        }
    },
};
