/**
 * database/migrations/2026_12_31_010000_clear_unsafe_sso_urls.php: browsers are sent to a SAML
 * connection's sign-in and logout addresses. Any saved before they were checked that isn't a web
 * address goes. It only clears values, so an install that ran the PHP migration finds nothing
 * left to clear.
 */
import { sql } from 'kysely';
import type { Migration } from 'kysely/migration';
import { hasColumn, hasTable } from './alter';

const TABLE = 'workspace_sso_connections';
const COLUMNS = ['idp_sso_url', 'idp_slo_url', 'idp_slo_response_url', 'idp_metadata_slo_url'];

export const clearUnsafeSsoUrls: Migration = {
    async up(db) {
        if (!(await hasTable(db, TABLE))) return;
        for (const column of COLUMNS) {
            if (!(await hasColumn(db, TABLE, column))) continue;
            await db
                .updateTable(TABLE)
                .set({ [column]: null })
                .where(sql.ref(column), 'is not', null)
                .where(sql`lower(${sql.ref(column)})`, 'not like', 'https://%')
                .where(sql`lower(${sql.ref(column)})`, 'not like', 'http://%')
                .execute();
        }
    },

    async down() {},
};
