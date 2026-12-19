import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn } from './alter';
import { USERS_APPEARANCE } from './laterColumns';

export const addAppearanceToUsers: Migration = {
    async up(db) {
        for (const column of USERS_APPEARANCE) {
            if (!(await hasColumn(db, 'users', column.name))) await addColumns(db, 'users', [column]);
        }
    },

    async down(db) {
        for (const column of USERS_APPEARANCE) {
            if (await hasColumn(db, 'users', column.name)) await dropColumns(db, 'users', [column.name]);
        }
    },
};
