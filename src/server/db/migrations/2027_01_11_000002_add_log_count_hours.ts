import { sql } from 'kysely';
import type { Migration } from 'kysely/migration';
import { createTable, dropTableIfExists, hasTable } from './alter';
import { dialectOf } from './dialect';

export const addLogCountHours: Migration = {
    async up(db) {
        if (!(await hasTable(db, 'log_counts'))) return;
        const dialect = dialectOf(db);
        if (dialect === 'mysql') {
            const index = await sql`select 1 from information_schema.statistics where table_schema = database() and table_name = 'log_counts' and index_name = 'log_counts_minute_index'`.execute(db);
            if (!index.rows.length) await db.schema.createIndex('log_counts_minute_index').on('log_counts').column('minute').execute();
        } else {
            // Kysely runs PostgreSQL migrations in a transaction, which rules out CONCURRENTLY.
            await db.schema.createIndex('log_counts_minute_index').ifNotExists().on('log_counts').column('minute').execute();
        }
        if (await hasTable(db, 'log_count_hours')) return;
        const unique = { name: 'log_count_hours_machine_id_hour_service_level_unique', columns: ['machine_id', 'hour', 'service', 'level'], unique: true };
        await createTable(db, {
            name: 'log_count_hours',
            columns: [
                { name: 'machine_id', type: 'bigInteger', unsigned: true },
                { name: 'hour', type: 'bigInteger' },
                { name: 'service', type: 'string', length: 200 },
                { name: 'level', type: 'string', length: 10 },
                { name: 'n', type: 'bigInteger', unsigned: true },
            ],
            indexes: [...(dialect === 'pgsql' ? [] : [unique]), { name: 'log_count_hours_hour_index', columns: ['hour'] }],
            foreign: [{ name: 'log_count_hours_machine_id_foreign', columns: ['machine_id'], on: 'machines', references: ['id'], onDelete: 'cascade' }],
        });
        if (dialect === 'pgsql') {
            await sql`create unique index log_count_hours_machine_id_hour_service_level_unique on log_count_hours (machine_id, hour, service, level) include (n)`.execute(db);
        }
    },
    async down(db) {
        await dropTableIfExists(db, 'log_count_hours');
        if (!(await hasTable(db, 'log_counts'))) return;
        const drop = db.schema.dropIndex('log_counts_minute_index');
        await (dialectOf(db) === 'mysql' ? drop.on('log_counts') : drop.ifExists()).execute();
    },
};
