import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn, hasTable } from './alter';
import { INSTALL_OFFSITE } from './laterColumns';

export const addOffsiteToInstallIdentity: Migration = {
    async up(db) {
        if (!(await hasTable(db, 'install_identity'))) return;
        for (const column of INSTALL_OFFSITE) {
            if (!(await hasColumn(db, 'install_identity', column.name))) await addColumns(db, 'install_identity', [column]);
        }
    },
    async down(db) {
        if (await hasColumn(db, 'install_identity', 'backup_destination_id')) {
            await dropColumns(db, 'install_identity', INSTALL_OFFSITE.map((column) => column.name));
        }
    },
};
