/**
 * database/migrations/2026_11_20_000000_create_sso_tables.php: single sign-on's tables, and
 * the workspace's Require SSO switch.
 *
 *   workspace_sso_connections    a workspace's SAML or OpenID Connect connection
 *   workspace_sso_role_mappings  an identity provider group and the role it gives
 *   sso_identities               who signed in through a connection, by the provider's subject
 *   workspaces.require_sso
 *
 * An install that ran the PHP migration already has them, so each is left alone where it
 * exists (and a database without the workspaces table is left alone, as the other migrations
 * after the baseline do).
 */
import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumns, createTable, dropColumns, dropTableIfExists, hasColumn, hasTable } from './alter';
import type { TableSpec } from './blueprint';
import { WORKSPACES_REQUIRE_SSO } from './laterColumns';

export const WORKSPACE_SSO_CONNECTIONS: TableSpec = {
    name: 'workspace_sso_connections',
    columns: [
        { name: 'id', type: 'bigIncrements' },
        { name: 'workspace_id', type: 'bigInteger', unsigned: true },
        { name: 'uid', type: 'string', length: 32 },
        { name: 'type', type: 'string', length: 8 },
        { name: 'name', type: 'string', length: 80 },
        { name: 'enabled', type: 'boolean', default: '0' },
        { name: 'issuer', type: 'string', length: 500, nullable: true },
        { name: 'client_id', type: 'string', length: 500, nullable: true },
        { name: 'client_secret', type: 'text', nullable: true },
        { name: 'scopes', type: 'string', length: 500, default: 'openid email profile' },
        { name: 'discovery', type: 'json', nullable: true },
        { name: 'discovery_fetched_at', type: 'timestamp', nullable: true },
        { name: 'jwks', type: 'json', nullable: true },
        { name: 'jwks_fetched_at', type: 'timestamp', nullable: true },
        { name: 'idp_entity_id', type: 'string', length: 500, nullable: true },
        { name: 'idp_sso_url', type: 'string', length: 1000, nullable: true },
        { name: 'idp_certificates', type: 'json', nullable: true },
        { name: 'idp_metadata_url', type: 'string', length: 1000, nullable: true },
        { name: 'sign_requests', type: 'boolean', default: '0' },
        { name: 'want_assertions_signed', type: 'boolean', default: '1' },
        { name: 'sp_certificate', type: 'text', nullable: true },
        { name: 'sp_private_key', type: 'text', nullable: true },
        { name: 'email_attribute', type: 'string', length: 255, nullable: true },
        { name: 'name_attribute', type: 'string', length: 255, nullable: true },
        { name: 'allow_idp_initiated', type: 'boolean', default: '0' },
        { name: 'default_role', type: 'string', length: 16, default: 'member' },
        { name: 'default_custom_role_id', type: 'bigInteger', unsigned: true, nullable: true },
        { name: 'group_attribute', type: 'string', length: 255, default: 'groups' },
        { name: 'sync_roles', type: 'boolean', default: '0' },
        { name: 'tested_at', type: 'timestamp', nullable: true },
        { name: 'last_used_at', type: 'timestamp', nullable: true },
        { name: 'created_at', type: 'timestamp', nullable: true },
        { name: 'updated_at', type: 'timestamp', nullable: true },
    ],
    indexes: [
        { name: 'workspace_sso_connections_workspace_id_unique', columns: ['workspace_id'], unique: true },
        { name: 'workspace_sso_connections_uid_unique', columns: ['uid'], unique: true },
    ],
    foreign: [
        { name: 'workspace_sso_connections_workspace_id_foreign', columns: ['workspace_id'], on: 'workspaces', references: ['id'], onDelete: 'cascade' },
        {
            name: 'workspace_sso_connections_default_custom_role_id_foreign',
            columns: ['default_custom_role_id'],
            on: 'workspace_custom_roles',
            references: ['id'],
            onDelete: 'set null',
        },
    ],
};

export const WORKSPACE_SSO_ROLE_MAPPINGS: TableSpec = {
    name: 'workspace_sso_role_mappings',
    columns: [
        { name: 'id', type: 'bigIncrements' },
        { name: 'workspace_id', type: 'bigInteger', unsigned: true },
        { name: 'group', type: 'string', length: 255 },
        { name: 'role', type: 'string', length: 16 },
        { name: 'custom_role_id', type: 'bigInteger', unsigned: true, nullable: true },
        { name: 'created_at', type: 'timestamp', nullable: true },
        { name: 'updated_at', type: 'timestamp', nullable: true },
    ],
    indexes: [{ name: 'workspace_sso_role_mappings_workspace_id_group_unique', columns: ['workspace_id', 'group'], unique: true }],
    foreign: [
        { name: 'workspace_sso_role_mappings_workspace_id_foreign', columns: ['workspace_id'], on: 'workspaces', references: ['id'], onDelete: 'cascade' },
        { name: 'workspace_sso_role_mappings_custom_role_id_foreign', columns: ['custom_role_id'], on: 'workspace_custom_roles', references: ['id'], onDelete: 'cascade' },
    ],
};

export const SSO_IDENTITIES: TableSpec = {
    name: 'sso_identities',
    columns: [
        { name: 'id', type: 'bigIncrements' },
        { name: 'connection_id', type: 'bigInteger', unsigned: true },
        { name: 'user_id', type: 'bigInteger', unsigned: true },
        { name: 'subject', type: 'string', length: 255 },
        { name: 'email', type: 'string', length: 255 },
        { name: 'last_login_at', type: 'timestamp', nullable: true },
        { name: 'created_at', type: 'timestamp', nullable: true },
        { name: 'updated_at', type: 'timestamp', nullable: true },
    ],
    indexes: [
        { name: 'sso_identities_connection_id_subject_unique', columns: ['connection_id', 'subject'], unique: true },
        { name: 'sso_identities_connection_id_user_id_unique', columns: ['connection_id', 'user_id'], unique: true },
    ],
    foreign: [
        { name: 'sso_identities_connection_id_foreign', columns: ['connection_id'], on: 'workspace_sso_connections', references: ['id'], onDelete: 'cascade' },
        { name: 'sso_identities_user_id_foreign', columns: ['user_id'], on: 'users', references: ['id'], onDelete: 'cascade' },
    ],
};

export const createSsoTables: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'workspaces'))) return;
        if (!(await hasTable(db, 'workspace_sso_connections'))) await createTable(db, WORKSPACE_SSO_CONNECTIONS);
        if (!(await hasTable(db, 'workspace_sso_role_mappings'))) await createTable(db, WORKSPACE_SSO_ROLE_MAPPINGS);
        if (!(await hasTable(db, 'sso_identities'))) await createTable(db, SSO_IDENTITIES);
        if (!(await hasColumn(db, 'workspaces', 'require_sso'))) await addColumns(db, 'workspaces', [WORKSPACES_REQUIRE_SSO]);
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        if (await hasColumn(db, 'workspaces', 'require_sso')) await dropColumns(db, 'workspaces', ['require_sso']);
        await dropTableIfExists(db, 'sso_identities');
        await dropTableIfExists(db, 'workspace_sso_role_mappings');
        await dropTableIfExists(db, 'workspace_sso_connections');
    },
};
