/**
 * database/migrations/2026_12_31_010100_give_sso_connections_their_own_redirect_uri.php: each
 * OpenID Connect connection gets a redirect URI of its own. The ones made before this keep the
 * shared address (shared_redirect_uri) until a test sign-in on the new one works, so nobody is
 * locked out. An install that ran the PHP migration already has the column, so it's left alone.
 */
import { sql } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn, hasTable } from './alter';
import type { ColumnSpec } from './blueprint';

const TABLE = 'workspace_sso_connections';

export const SHARED_REDIRECT_URI: ColumnSpec = { name: 'shared_redirect_uri', type: 'boolean', default: '0' };

export const giveSsoConnectionsTheirOwnRedirectUri: Migration = {
    async up(db) {
        if (!(await hasTable(db, TABLE)) || (await hasColumn(db, TABLE, SHARED_REDIRECT_URI.name))) return;
        await addColumns(db, TABLE, [SHARED_REDIRECT_URI]);

        await db.updateTable(TABLE).set({ shared_redirect_uri: sql`true` }).where('type', '=', 'oidc').where('issuer', 'is not', null).execute();
    },

    async down(db) {
        if (!(await hasTable(db, TABLE)) || !(await hasColumn(db, TABLE, SHARED_REDIRECT_URI.name))) return;
        await dropColumns(db, TABLE, [SHARED_REDIRECT_URI.name]);
    },
};
