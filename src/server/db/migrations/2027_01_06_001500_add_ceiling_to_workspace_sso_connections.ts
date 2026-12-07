/**
 * database/migrations/2026_12_31_010400_add_ceiling_to_workspace_sso_connections.php: the access of
 * whoever set the connection up. A connection never gives anyone more than that. Connections made
 * before this have none stored and give up to what an Admin has. An install that ran the PHP
 * migration already has the column, so it's left alone.
 */
import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn, hasTable } from './alter';
import type { ColumnSpec } from './blueprint';

const TABLE = 'workspace_sso_connections';

export const SSO_CONNECTION_CEILING: ColumnSpec = { name: 'ceiling', type: 'json', nullable: true };

export const addCeilingToWorkspaceSsoConnections: Migration = {
    async up(db) {
        if (!(await hasTable(db, TABLE)) || (await hasColumn(db, TABLE, SSO_CONNECTION_CEILING.name))) return;
        await addColumns(db, TABLE, [SSO_CONNECTION_CEILING]);
    },

    async down(db) {
        if (!(await hasTable(db, TABLE)) || !(await hasColumn(db, TABLE, SSO_CONNECTION_CEILING.name))) return;
        await dropColumns(db, TABLE, [SSO_CONNECTION_CEILING.name]);
    },
};
