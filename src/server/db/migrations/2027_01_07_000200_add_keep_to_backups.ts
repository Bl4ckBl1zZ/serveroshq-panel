/**
 * database/migrations/2026_12_31_010800_add_keep_to_backups.php: how many the daemon was told to
 * keep when it took this backup, or null when it wasn't told (it then counts a failed upload
 * toward those kept, too).
 *
 *   $table->unsignedSmallInteger('keep')->nullable()->after('trigger');
 *
 * An install that ran the PHP migration already has the column, so it is left alone. MySQL puts
 * it after `trigger`; SQLite and PostgreSQL add it at the end.
 */
import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumnAfter, dropColumns, hasColumn, hasTable } from './alter';
import { BACKUPS_KEEP as column } from './laterColumns';

export const addKeepToBackups: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'backups')) || (await hasColumn(db, 'backups', column.name))) return;
        await addColumnAfter(db, 'backups', column, 'trigger');
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        if (await hasColumn(db, 'backups', column.name)) await dropColumns(db, 'backups', [column.name]);
    },
};
