/**
 * database/migrations/2026_12_31_005700_add_auth_mount_to_openbao_integrations.php (upstream 50abb6a)
 *
 * OpenBao accounts connected before the AppRole path field have no auth_mount in their
 * credentials, so their fingerprint (a hash of the credentials) never matches the same
 * account connected again, which always has one, and it isn't caught as connected already.
 * They get the default path they've always signed in at, and the fingerprint that goes with
 * it. A row whose new fingerprint another row in its workspace already has is that
 * duplicate, and is left as it is for its workspace to disconnect.
 *
 * An install that ran the PHP migration has auth_mount on every row already, so this
 * changes nothing there.
 */
import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { phpJsonEncode } from '@/server/casts/WorkflowGraph';
import { DecryptException, decryptString, encryptString } from '@/server/laravel/encrypter';
import { appKeyRaw, hashHmac } from '@/server/laravel/hmac';
import { hasTable } from './alter';

/** Integration::fingerprintOf, kept here so the migration doesn't change if the model does. */
function fingerprintOf(provider: string, credentials: Record<string, unknown>): string {
    const keys = Object.keys(credentials).sort();
    const json = keys.length === 0 ? '[]' : phpJsonEncode(Object.fromEntries(keys.map((k) => [k, credentials[k]])));
    return hashHmac('sha256', provider + '\n' + json, appKeyRaw());
}

export const addAuthMountToOpenbaoIntegrations: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>) {
        if (!(await hasTable(db, 'integrations'))) return;
        let after = 0;
        for (;;) {
            const rows = (await db
                .selectFrom('integrations')
                .select(['id', 'workspace_id', 'credentials'])
                .where('provider', '=', 'openbao')
                .where('id', '>', after)
                .orderBy('id')
                .limit(200)
                .execute()) as { id: number; workspace_id: number; credentials: string | null }[];
            if (rows.length === 0) break;
            for (const row of rows) {
                after = Number(row.id);
                let credentials: unknown;
                try {
                    credentials = JSON.parse(decryptString(String(row.credentials ?? '')));
                } catch (e) {
                    if (e instanceof DecryptException || e instanceof SyntaxError) continue;
                    throw e;
                }
                if (credentials === null || typeof credentials !== 'object' || Array.isArray(credentials) || 'auth_mount' in credentials) continue;
                const withMount: Record<string, unknown> = { ...(credentials as Record<string, unknown>), auth_mount: 'approle' };
                const sorted = Object.fromEntries(Object.keys(withMount).sort().map((k) => [k, withMount[k]]));
                const fingerprint = fingerprintOf('openbao', sorted);
                const clash = await db
                    .selectFrom('integrations')
                    .select('id')
                    .where('workspace_id', '=', row.workspace_id)
                    .where('provider', '=', 'openbao')
                    .where('fingerprint', '=', fingerprint)
                    .executeTakeFirst();
                if (clash) continue;
                await db
                    .updateTable('integrations')
                    .set({ credentials: encryptString(JSON.stringify(sorted)), fingerprint })
                    .where('id', '=', row.id)
                    .execute();
            }
        }
    },

    // Nothing to undo: a credential that names the default path signs in where one without it did.
    async down() {},
};
