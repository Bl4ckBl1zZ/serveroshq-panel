/**
 * database/migrations/2026_11_21_000000_complete_sso.php: a workspace may have more than one
 * connection, SAML connections get encryption keys (and a next pair while they rotate), single
 * logout and the metadata refresh's outcome, a connection serves chosen verified domains, and
 * the sign-ins it started are tracked so a logout from the identity provider can end them.
 *
 *   workspace_sso_connections         workspace_id is no longer unique; the new columns
 *   workspace_sso_connection_domains  the verified domains a connection serves
 *   sso_sessions                      a session signed in through a connection
 *
 * Existing connections serve every verified domain of their workspace, as before, and keep not
 * requiring encrypted assertions (new ones require them). An install
 * that ran the PHP migration already has the columns and tables, so each step is left alone
 * where it was done.
 */
import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumns, createTable, dropColumns, dropTableIfExists, hasColumn, hasTable } from './alter';
import { wrap, type ColumnSpec, type TableSpec } from './blueprint';
import { dialectOf } from './dialect';

export const SSO_CONNECTION_COLUMNS: ColumnSpec[] = [
    { name: 'sp_encryption_certificate', type: 'text', nullable: true },
    { name: 'sp_encryption_private_key', type: 'text', nullable: true },
    { name: 'sp_encryption_next_certificate', type: 'text', nullable: true },
    { name: 'sp_encryption_next_private_key', type: 'text', nullable: true },
    // Added with default false, then changed to true in the PHP migration.
    { name: 'require_encrypted_assertions', type: 'boolean', default: '1' },
    { name: 'idp_slo_url', type: 'string', length: 1000, nullable: true },
    { name: 'idp_metadata_slo_url', type: 'string', length: 1000, nullable: true },
    { name: 'idp_slo_response_url', type: 'string', length: 1000, nullable: true },
    { name: 'idp_metadata_refreshed_at', type: 'timestamp', nullable: true },
    { name: 'idp_metadata_error', type: 'string', length: 500, nullable: true },
];

export const WORKSPACE_SSO_CONNECTION_DOMAINS: TableSpec = {
    name: 'workspace_sso_connection_domains',
    columns: [
        { name: 'id', type: 'bigIncrements' },
        { name: 'connection_id', type: 'bigInteger', unsigned: true },
        { name: 'email_domain_id', type: 'bigInteger', unsigned: true },
        { name: 'created_at', type: 'timestamp', nullable: true },
        { name: 'updated_at', type: 'timestamp', nullable: true },
    ],
    indexes: [{ name: 'workspace_sso_connection_domains_email_domain_id_unique', columns: ['email_domain_id'], unique: true }],
    foreign: [
        {
            name: 'workspace_sso_connection_domains_connection_id_foreign',
            columns: ['connection_id'],
            on: 'workspace_sso_connections',
            references: ['id'],
            onDelete: 'cascade',
        },
        {
            name: 'workspace_sso_connection_domains_email_domain_id_foreign',
            columns: ['email_domain_id'],
            on: 'workspace_email_domains',
            references: ['id'],
            onDelete: 'cascade',
        },
    ],
};

export const SSO_SESSIONS: TableSpec = {
    name: 'sso_sessions',
    columns: [
        { name: 'id', type: 'bigIncrements' },
        { name: 'connection_id', type: 'bigInteger', unsigned: true },
        { name: 'user_id', type: 'bigInteger', unsigned: true },
        { name: 'session_id', type: 'string', length: 255 },
        { name: 'saml_name_id', type: 'string', length: 500, nullable: true },
        { name: 'saml_name_id_format', type: 'string', length: 255, nullable: true },
        { name: 'saml_session_index', type: 'string', length: 255, nullable: true },
        { name: 'oidc_sid', type: 'string', length: 255, nullable: true },
        { name: 'oidc_sub', type: 'string', length: 255, nullable: true },
        { name: 'id_token', type: 'text', nullable: true },
        { name: 'created_at', type: 'timestamp', nullable: true },
        { name: 'updated_at', type: 'timestamp', nullable: true },
    ],
    indexes: [
        { name: 'sso_sessions_session_id_index', columns: ['session_id'] },
        { name: 'sso_sessions_connection_id_saml_name_id_index', columns: ['connection_id', 'saml_name_id'] },
        { name: 'sso_sessions_connection_id_oidc_sid_index', columns: ['connection_id', 'oidc_sid'] },
        { name: 'sso_sessions_connection_id_oidc_sub_index', columns: ['connection_id', 'oidc_sub'] },
    ],
    foreign: [
        { name: 'sso_sessions_connection_id_foreign', columns: ['connection_id'], on: 'workspace_sso_connections', references: ['id'], onDelete: 'cascade' },
        { name: 'sso_sessions_user_id_foreign', columns: ['user_id'], on: 'users', references: ['id'], onDelete: 'cascade' },
    ],
};

const TABLE = 'workspace_sso_connections';
const UNIQUE = 'workspace_sso_connections_workspace_id_unique';
const INDEX = 'workspace_sso_connections_workspace_id_index';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(db: Kysely<any>, statements: string[]): Promise<void> {
    for (const statement of statements) await sql.raw(statement).execute(db);
}

/** workspace_id: from a unique index to a plain one (MySQL needs the new one first, for the foreign key). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ununiqueWorkspaceId(db: Kysely<any>): Promise<void> {
    const d = dialectOf(db);
    const table = wrap(TABLE, d);
    if (d === 'mysql') {
        await run(db, [`alter table ${table} add index ${wrap(INDEX, d)}(${wrap('workspace_id', d)})`, `alter table ${table} drop index ${wrap(UNIQUE, d)}`]);
    } else if (d === 'pgsql') {
        await run(db, [`alter table ${table} drop constraint ${wrap(UNIQUE, d)}`, `create index ${wrap(INDEX, d)} on ${table} (${wrap('workspace_id', d)})`]);
    } else {
        await run(db, [`drop index ${wrap(UNIQUE, d)}`, `create index ${wrap(INDEX, d)} on ${table} (${wrap('workspace_id', d)})`]);
    }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function reuniqueWorkspaceId(db: Kysely<any>): Promise<void> {
    const d = dialectOf(db);
    const table = wrap(TABLE, d);
    if (d === 'mysql') {
        await run(db, [`alter table ${table} add unique ${wrap(UNIQUE, d)}(${wrap('workspace_id', d)})`, `alter table ${table} drop index ${wrap(INDEX, d)}`]);
    } else if (d === 'pgsql') {
        await run(db, [`drop index ${wrap(INDEX, d)}`, `alter table ${table} add constraint ${wrap(UNIQUE, d)} unique (${wrap('workspace_id', d)})`]);
    } else {
        await run(db, [`drop index ${wrap(INDEX, d)}`, `create unique index ${wrap(UNIQUE, d)} on ${table} (${wrap('workspace_id', d)})`]);
    }
}

export const completeSso: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, TABLE))) return;
        if (!(await hasColumn(db, TABLE, 'sp_encryption_certificate'))) {
            await ununiqueWorkspaceId(db);
            await addColumns(db, TABLE, SSO_CONNECTION_COLUMNS);
            // PHP adds require_encrypted_assertions defaulting to false, then makes true the default:
            // connections made before stay as they were, new ones require encryption.
            await db.updateTable(TABLE).set({ require_encrypted_assertions: sql`false` }).execute();
        }

        if (!(await hasTable(db, 'workspace_sso_connection_domains'))) {
            await createTable(db, WORKSPACE_SSO_CONNECTION_DOMAINS);
            const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
            const connections = await db.selectFrom(TABLE).select(['id', 'workspace_id']).execute();
            for (const connection of connections) {
                const domains = await db.selectFrom('workspace_email_domains').select('id').where('workspace_id', '=', connection.workspace_id).where('verified_at', 'is not', null).execute();
                for (const domain of domains) {
                    const taken = await db.selectFrom('workspace_sso_connection_domains').select('id').where('email_domain_id', '=', domain.id).executeTakeFirst();
                    if (taken) continue;
                    await db.insertInto('workspace_sso_connection_domains').values({ connection_id: connection.id, email_domain_id: domain.id, created_at: now, updated_at: now }).execute();
                }
            }
        }

        if (!(await hasTable(db, 'sso_sessions'))) await createTable(db, SSO_SESSIONS);
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        await dropTableIfExists(db, 'sso_sessions');
        await dropTableIfExists(db, 'workspace_sso_connection_domains');
        if (await hasColumn(db, TABLE, 'sp_encryption_certificate')) {
            await dropColumns(
                db,
                TABLE,
                SSO_CONNECTION_COLUMNS.map((c) => c.name),
            );
            await reuniqueWorkspaceId(db);
        }
    },
};
