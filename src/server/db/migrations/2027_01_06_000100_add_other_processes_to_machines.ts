/**
 * database/migrations/2026_12_31_005900_add_other_processes_to_machines.php: the
 * `other_processes` column on machines, what runs outside its services, from daemons that
 * report it.
 *
 *   $table->json('other_processes')->nullable()->after('service_stats');
 *
 * An install that ran the PHP migration already has the column, so it is left alone (and so is
 * a database without a machines table, which has nothing to add it to). MySQL puts it after
 * `service_stats`, as Laravel's `->after()` did; SQLite and PostgreSQL add it at the end, as
 * Laravel's grammars do there.
 */
import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn, hasTable } from './alter';
import { compileColumn, wrap } from './blueprint';
import { dialectOf } from './dialect';
import { MACHINES_OTHER_PROCESSES as column } from './laterColumns';

export const addOtherProcessesToMachines: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'machines')) || (await hasColumn(db, 'machines', 'other_processes'))) return;
        if (dialectOf(db) === 'mysql') {
            await sql.raw(`alter table ${wrap('machines', 'mysql')} add ${compileColumn(column, 'mysql')} after ${wrap('service_stats', 'mysql')}`).execute(db);
            return;
        }
        await addColumns(db, 'machines', [column]);
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        if (await hasColumn(db, 'machines', 'other_processes')) await dropColumns(db, 'machines', ['other_processes']);
    },
};
