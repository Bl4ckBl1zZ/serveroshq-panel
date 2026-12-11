/**
 * database/migrations/2026_12_31_010700_add_backup_kept_from_to_machines.php: per service, the
 * oldest backup still on the machine when it was told to keep more. Anything older was already
 * removed, so a higher number never brings it back.
 *
 *   $table->json('backup_kept_from')->nullable()->after('backup_keep');
 *
 * An install that ran the PHP migration already has the column, so it is left alone. MySQL puts
 * it after `backup_keep`; SQLite and PostgreSQL add it at the end.
 */
import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumnAfter, dropColumns, hasColumn, hasTable } from './alter';
import { MACHINES_BACKUP_KEPT_FROM as column } from './laterColumns';

export const addBackupKeptFromToMachines: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'machines')) || (await hasColumn(db, 'machines', column.name))) return;
        await addColumnAfter(db, 'machines', column, 'backup_keep');
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        if (await hasColumn(db, 'machines', column.name)) await dropColumns(db, 'machines', [column.name]);
    },
};
