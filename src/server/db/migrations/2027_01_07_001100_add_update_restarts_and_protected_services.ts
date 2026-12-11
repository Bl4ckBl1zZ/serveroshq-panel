/**
 * database/migrations/2026_12_31_011100_add_update_restarts_and_protected_services.php: what
 * installing each update may restart, the services an automatic install mustn't restart, and
 * what a rollout left out on a machine and may have restarted there (UpdateRestarts).
 *
 *   $table->json('services')->nullable();             // machine_package_updates
 *   $table->json('protected_services')->nullable();   // machines and machine_policies
 *   $table->json('held_back')->nullable();            // package_rollout_machines
 *   $table->json('restarts')->nullable();             // package_rollout_machines
 *
 * An install that ran the PHP migration already has the columns, so each is left alone (and so
 * is a database without the table). Laravel adds them at the end on every driver.
 */
import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn, hasTable } from './alter';
import type { ColumnSpec } from './blueprint';
import { MACHINE_PACKAGE_UPDATES_SERVICES, MACHINE_POLICIES_PROTECTED_SERVICES, MACHINES_PROTECTED_SERVICES, PACKAGE_ROLLOUT_MACHINES_HELD_BACK, PACKAGE_ROLLOUT_MACHINES_RESTARTS } from './laterColumns';

const COLUMNS: [string, ColumnSpec[]][] = [
    ['machine_package_updates', [MACHINE_PACKAGE_UPDATES_SERVICES]],
    ['machines', [MACHINES_PROTECTED_SERVICES]],
    ['machine_policies', [MACHINE_POLICIES_PROTECTED_SERVICES]],
    ['package_rollout_machines', [PACKAGE_ROLLOUT_MACHINES_HELD_BACK, PACKAGE_ROLLOUT_MACHINES_RESTARTS]],
];

export const addUpdateRestartsAndProtectedServices: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        for (const [table, columns] of COLUMNS) {
            if (!(await hasTable(db, table))) continue;
            const missing: ColumnSpec[] = [];
            for (const column of columns) {
                if (!(await hasColumn(db, table, column.name))) missing.push(column);
            }
            if (missing.length > 0) await addColumns(db, table, missing);
        }
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        for (const [table, columns] of [...COLUMNS].reverse()) {
            const present: string[] = [];
            for (const column of columns) {
                if (await hasColumn(db, table, column.name)) present.push(column.name);
            }
            if (present.length > 0) await dropColumns(db, table, present);
        }
    },
};
