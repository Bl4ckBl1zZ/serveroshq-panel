/** database/migrations/2027_01_08_000000_add_blur_ips_to_users_table.php, named after the newest one here: the migrator refuses one that sorts before a migration that ran. */
import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn } from './alter';
import { USERS_BLUR_IPS } from './laterColumns';

export const addBlurIpsToUsers: Migration = {
    async up(db) {
        if (!(await hasColumn(db, 'users', 'blur_ips'))) await addColumns(db, 'users', [USERS_BLUR_IPS]);
    },
    async down(db) {
        if (await hasColumn(db, 'users', 'blur_ips')) await dropColumns(db, 'users', ['blur_ips']);
    },
};
