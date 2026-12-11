/**
 * database/migrations/2026_12_31_005800_add_backup_keep_to_machines.php: how many backups of
 * each service the machine keeps to restore from. 7 is what every daemon kept before it could
 * be chosen.
 *
 *   $table->unsignedSmallInteger('backup_keep')->default(7)->after('backup_schedule');
 *
 * An install that ran the PHP migration already has the column, so it is left alone (and so is
 * a database without a machines table). MySQL puts it after `backup_schedule`, as Laravel's
 * `->after()` did; SQLite and PostgreSQL add it at the end, as Laravel's grammars do there.
 */
import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumnAfter, dropColumns, hasColumn, hasTable } from './alter';
import { MACHINES_BACKUP_KEEP as column } from './laterColumns';

export const addBackupKeepToMachines: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'machines')) || (await hasColumn(db, 'machines', column.name))) return;
        await addColumnAfter(db, 'machines', column, 'backup_schedule');
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        if (await hasColumn(db, 'machines', column.name)) await dropColumns(db, 'machines', [column.name]);
    },
};
