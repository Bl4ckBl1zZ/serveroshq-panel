/**
 * What the machines list, the home page and the updates page look rows up by. Upstream's
 * database/migrations/2027_01_09_000000_add_dashboard_performance_indexes.php, named after the
 * port's newest migration because Kysely only adds migrations at the end. An install that ran
 * the PHP one has the indexes already, so they're left as they are.
 */
import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { hasTable } from './alter';
import { dialectOf } from './dialect';

const indexes = [
    { table: 'daemon_jobs', columns: ['machine_id', 'kind', 'created_at'] },
    { table: 'machine_vulnerabilities', columns: ['machine_id', 'resolved_at'] },
    { table: 'machine_package_updates', columns: ['machine_id', 'security'] },
].map((index) => ({ ...index, name: `${index.table}_${index.columns.join('_')}_index` }));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function hasIndex(db: Kysely<any>, table: string, name: string): Promise<boolean> {
    const dialect = dialectOf(db);
    const found =
        dialect === 'sqlite'
            ? await sql`select 1 from sqlite_master where type = 'index' and tbl_name = ${table} and name = ${name}`.execute(db)
            : dialect === 'pgsql'
              ? await sql`select 1 from pg_catalog.pg_indexes where schemaname = current_schema() and tablename = ${table} and indexname = ${name}`.execute(db)
              : await sql`select 1 from information_schema.statistics where table_schema = database() and table_name = ${table} and index_name = ${name}`.execute(db);

    return found.rows.length > 0;
}

export const addDashboardPerformanceIndexes: Migration = {
    async up(db) {
        for (const { table, columns, name } of indexes) {
            if (!(await hasTable(db, table)) || (await hasIndex(db, table, name))) continue;
            await db.schema.createIndex(name).on(table).columns(columns).execute();
        }
    },

    async down(db) {
        for (const { table, name } of indexes) {
            if (!(await hasTable(db, table)) || !(await hasIndex(db, table, name))) continue;
            const drop = db.schema.dropIndex(name);
            await (dialectOf(db) === 'mysql' ? drop.on(table) : drop).execute();
        }
    },
};
