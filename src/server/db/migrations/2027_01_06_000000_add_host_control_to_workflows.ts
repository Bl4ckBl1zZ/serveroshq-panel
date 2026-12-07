/**
 * database/migrations/2026_12_31_005900_add_host_control_to_workflows.php: whether a workflow
 * was last saved, and a run started, by someone who may deploy what controls a machine (the
 * dashboard, or a connection allowed to run commands). Workflows from before this keep working.
 *
 *   $table->boolean('host_control')->default(true);   // on workflows and on workflow_runs
 *
 * An install that ran the PHP migration already has the columns, so each is left alone (and so
 * is a database without the table). Laravel adds them at the end on every driver.
 */
import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn, hasTable } from './alter';
import { WORKFLOWS_HOST_CONTROL as column } from './laterColumns';

const TABLES = ['workflows', 'workflow_runs'];

export const addHostControlToWorkflows: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        for (const table of TABLES) {
            if (!(await hasTable(db, table)) || (await hasColumn(db, table, column.name))) continue;
            await addColumns(db, table, [column]);
        }
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        for (const table of TABLES) {
            if (await hasColumn(db, table, column.name)) await dropColumns(db, table, [column.name]);
        }
    },
};
