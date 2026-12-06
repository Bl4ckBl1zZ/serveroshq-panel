/**
 * database/migrations/2026_12_31_010500_add_proved_trust_to_workspace_sso_connections.php: what
 * the connection trusted when its people last linked or proved their accounts: the issuer and
 * client, or the entity ID and certificates. Empty until the connection is next changed, which
 * reads it from the row. An install that ran the PHP migration already has the column, so it's
 * left alone.
 */
import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn, hasTable } from './alter';
import type { ColumnSpec } from './blueprint';

const TABLE = 'workspace_sso_connections';

export const SSO_CONNECTION_PROVED_TRUST: ColumnSpec = { name: 'proved_trust', type: 'json', nullable: true };

export const addProvedTrustToWorkspaceSsoConnections: Migration = {
    async up(db) {
        if (!(await hasTable(db, TABLE)) || (await hasColumn(db, TABLE, SSO_CONNECTION_PROVED_TRUST.name))) return;
        await addColumns(db, TABLE, [SSO_CONNECTION_PROVED_TRUST]);
    },

    async down(db) {
        if (!(await hasTable(db, TABLE)) || !(await hasColumn(db, TABLE, SSO_CONNECTION_PROVED_TRUST.name))) return;
        await dropColumns(db, TABLE, [SSO_CONNECTION_PROVED_TRUST.name]);
    },
};
