/**
 * database/migrations/2026_12_31_005800_add_restarts_to_machines.php: the `restarts` column
 * on machines, what still runs files an update replaced (StaleServices).
 *
 *   $table->json('restarts')->nullable()->after('reboot_required');
 *
 * An install that ran the PHP migration already has the column, so it is left alone (and so is
 * a database without a machines table, which has nothing to add it to). MySQL
 * puts it after `reboot_required`, as Laravel's `->after()` did; SQLite and PostgreSQL add it
 * at the end, as Laravel's grammars do there.
 */
import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn, hasTable } from './alter';
import { compileColumn, wrap } from './blueprint';
import { dialectOf } from './dialect';
import { MACHINES_RESTARTS as column } from './laterColumns';

export const addRestartsToMachines: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'machines')) || (await hasColumn(db, 'machines', 'restarts'))) return;
        if (dialectOf(db) === 'mysql') {
            await sql.raw(`alter table ${wrap('machines', 'mysql')} add ${compileColumn(column, 'mysql')} after ${wrap('reboot_required', 'mysql')}`).execute(db);
            return;
        }
        await addColumns(db, 'machines', [column]);
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        if (await hasColumn(db, 'machines', 'restarts')) await dropColumns(db, 'machines', ['restarts']);
    },
};
