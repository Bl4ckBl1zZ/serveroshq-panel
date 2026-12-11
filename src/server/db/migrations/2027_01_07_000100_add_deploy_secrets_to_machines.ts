/**
 * database/migrations/2026_12_31_010600_add_deploy_secrets_to_machines.php: whether a
 * machine's daemon said in its last hello that deploys can carry `secrets` (OpenBao one-time
 * tokens).
 *
 *   $table->boolean('deploy_secrets')->default(false);
 *
 * An install that ran the PHP migration already has the column, so it is left alone (and so is
 * a database without a machines table, which has nothing to add it to).
 */
import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn, hasTable } from './alter';
import { MACHINES_DEPLOY_SECRETS as column } from './laterColumns';

export const addDeploySecretsToMachines: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'machines')) || (await hasColumn(db, 'machines', column.name))) return;
        await addColumns(db, 'machines', [column]);
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        if (await hasColumn(db, 'machines', column.name)) await dropColumns(db, 'machines', [column.name]);
    },
};
