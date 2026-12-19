import { sql } from 'kysely';
import type { Migration } from 'kysely/migration';
import { hasColumn } from './alter';
import { dialectOf } from './dialect';

const lookups = {
    machines: ['workspace_id', 'machine_policy_id', 'backup_destination_id'],
    user_workspace: ['user_id'],
    machine_vulnerabilities: ['vulnerability_id'],
    image_vulnerabilities: ['vulnerability_id'],
    daemon_jobs: ['workflow_run_id', 'agent_fix_id'],
    service_samples: ['ts'],
};
const readings = ['cpu', 'cpu_max', 'mem_used', 'mem_max', 'disk_percent', 'net_rx', 'net_tx'];
const indexes = [
    { table: 'machine_samples', column: 'machine_id', name: 'machine_samples_machine_id_ts_readings_index' },
    ...Object.entries(lookups).flatMap(([table, columns]) => columns.map((column) => ({ table, column, name: `${table}_${column}_index` }))),
];

export const addLookupIndexes: Migration = {
    async up(db) {
        const dialect = dialectOf(db);
        for (const { table, column, name } of indexes) {
            if (!(await hasColumn(db, table, column))) continue;
            const samples = table === 'machine_samples';
            // MySQL usually has a single-column index already from the foreign key.
            const exists = dialect === 'mysql'
                ? await sql`select index_name from information_schema.statistics where table_schema = database() and table_name = ${table}
                    group by index_name having index_name = ${name} or (count(*) = 1 and min(column_name) = ${samples ? '' : column})`.execute(db)
                : dialect === 'pgsql'
                  ? await sql`select 1 from pg_indexes where schemaname = current_schema() and tablename = ${table}
                        and (indexname = ${name} or indexdef like ${samples ? '' : '% (' + column + ')'})`.execute(db)
                  : await sql`select 1 from pragma_index_list(${table}) as i where i.name = ${name}
                        or (select group_concat(name) from pragma_index_info(i.name)) = ${samples ? '' : column}`.execute(db);
            if (exists.rows.length) continue;
            const columns = samples ? ['machine_id', 'ts', ...(dialect === 'pgsql' ? [] : readings)] : [column];
            if (dialect === 'pgsql') {
                const concurrent = db.isTransaction ? sql`` : sql`concurrently`;
                const include = samples ? sql`include (${sql.join(readings.map((c) => sql.ref(c)))})` : sql``;
                await sql`create index ${concurrent} ${sql.id(name)} on ${sql.table(table)} (${sql.join(columns.map((c) => sql.ref(c)))}) ${include}`.execute(db);
            } else {
                await db.schema.createIndex(name).on(table).columns(columns).execute();
            }
        }
        if (dialect === 'pgsql' && await hasColumn(db, 'machine_samples', 'machine_id')) {
            const version = await sql<{ server_version_num: string }>`show server_version_num`.execute(db);
            if (Number(version.rows[0].server_version_num) >= 130000) {
                await sql`alter table machine_samples set (autovacuum_vacuum_insert_threshold = 20000, autovacuum_vacuum_insert_scale_factor = 0)`.execute(db);
            }
        }
    },

    async down(db) {
        const dialect = dialectOf(db);
        if (dialect === 'pgsql' && await hasColumn(db, 'machine_samples', 'machine_id')) {
            const version = await sql<{ server_version_num: string }>`show server_version_num`.execute(db);
            if (Number(version.rows[0].server_version_num) >= 130000) {
                await sql`alter table machine_samples reset (autovacuum_vacuum_insert_threshold, autovacuum_vacuum_insert_scale_factor)`.execute(db);
            }
        }
        for (const { table, name } of indexes) {
            if (dialect === 'mysql') {
                const exists = await sql`select 1 from information_schema.statistics where table_schema = database() and table_name = ${table} and index_name = ${name}`.execute(db);
                if (exists.rows.length) await db.schema.dropIndex(name).on(table).execute();
            } else {
                await db.schema.dropIndex(name).ifExists().execute();
            }
        }
    },
};
