/**
 * database/migrations/2027_01_02_000000_add_dashboard_design_to_users_table.php, named after the newest one here:
 * the migrator refuses one that sorts before a migration that ran.
 *
 * Unlike upstream, which leaves older accounts on the classic dashboard, every account that's here
 * when the column is added starts on the new one. Anyone can switch back in Settings, Appearance.
 */
import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn } from './alter';
import { USERS_DASHBOARD_DESIGN } from './laterColumns';

export const addDashboardDesignToUsers: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        // An install that had the column already has people's choices in it: leave them.
        if (await hasColumn(db, 'users', 'dashboard_design')) return;
        await addColumns(db, 'users', [USERS_DASHBOARD_DESIGN]);
        await db.updateTable('users').set({ dashboard_design: 'new' }).execute();
    },
    async down(db) {
        if (await hasColumn(db, 'users', 'dashboard_design')) await dropColumns(db, 'users', ['dashboard_design']);
    },
};
