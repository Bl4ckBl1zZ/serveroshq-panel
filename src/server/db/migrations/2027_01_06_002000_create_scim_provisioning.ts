/**
 * database/migrations/2026_11_20_000000_create_scim_provisioning.php: SCIM provisioning.
 *
 *   workspace_scim_tokens  the bearer tokens identity providers provision a workspace with
 *   scim_users             people a provider provisioned, tied to their ServerOS account
 *   scim_groups            groups a provider pushed
 *   scim_group_members     who is in each group
 *   workspaces             scim_default_role and scim_default_custom_role_id, the role
 *                          provisioned people join as when no group maps to one
 *
 * An install that ran the PHP migration (or the identity package's before SCIM moved into the
 * panel) already has these, so each table and column is only made when it's missing. A
 * database without the workspaces, users and workspace_custom_roles tables they point at is
 * left alone, as the other migrations after the baseline do.
 */
import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumns, createTable, dropColumns, dropConstrainedForeignId, dropTableIfExists, hasColumn, hasTable, withoutForeignKeys } from './alter';
import { baselineTables } from './baseline.tables';
import type { ForeignSpec, TableSpec } from './blueprint';
import { WORKSPACES_SCIM_DEFAULT_CUSTOM_ROLE_ID, WORKSPACES_SCIM_DEFAULT_ROLE } from './laterColumns';

export const WORKSPACE_SCIM_TOKENS: TableSpec = {
    name: 'workspace_scim_tokens',
    columns: [
        { name: 'id', type: 'bigIncrements' },
        { name: 'workspace_id', type: 'bigInteger', unsigned: true },
        { name: 'name', type: 'string', length: 80 },
        { name: 'token_hash', type: 'string', length: 64 },
        { name: 'token_prefix', type: 'string', length: 16 },
        { name: 'last_used_at', type: 'timestamp', nullable: true },
        { name: 'last_used_ip', type: 'string', length: 45, nullable: true },
        { name: 'created_by', type: 'bigInteger', unsigned: true, nullable: true },
        { name: 'revoked_at', type: 'timestamp', nullable: true },
        { name: 'created_at', type: 'timestamp', nullable: true },
        { name: 'updated_at', type: 'timestamp', nullable: true },
    ],
    indexes: [
        { name: 'workspace_scim_tokens_token_hash_unique', columns: ['token_hash'], unique: true },
        { name: 'workspace_scim_tokens_workspace_id_revoked_at_index', columns: ['workspace_id', 'revoked_at'] },
    ],
    foreign: [
        { name: 'workspace_scim_tokens_workspace_id_foreign', columns: ['workspace_id'], on: 'workspaces', references: ['id'], onDelete: 'cascade' },
        { name: 'workspace_scim_tokens_created_by_foreign', columns: ['created_by'], on: 'users', references: ['id'], onDelete: 'set null' },
    ],
};

export const SCIM_USERS: TableSpec = {
    name: 'scim_users',
    columns: [
        { name: 'id', type: 'bigIncrements' },
        { name: 'uuid', type: 'uuid' },
        { name: 'workspace_id', type: 'bigInteger', unsigned: true },
        { name: 'user_id', type: 'bigInteger', unsigned: true },
        { name: 'external_id', type: 'string', length: 255, nullable: true },
        { name: 'user_name', type: 'string', length: 255 },
        { name: 'user_name_key', type: 'string', length: 255 },
        { name: 'active', type: 'boolean', default: '1' },
        { name: 'created_user', type: 'boolean', default: '0' },
        { name: 'resource', type: 'json', nullable: true },
        { name: 'created_at', type: 'timestamp', nullable: true },
        { name: 'updated_at', type: 'timestamp', nullable: true },
    ],
    indexes: [
        { name: 'scim_users_uuid_unique', columns: ['uuid'], unique: true },
        { name: 'scim_users_workspace_id_user_name_key_unique', columns: ['workspace_id', 'user_name_key'], unique: true },
        { name: 'scim_users_workspace_id_user_id_unique', columns: ['workspace_id', 'user_id'], unique: true },
        { name: 'scim_users_workspace_id_external_id_index', columns: ['workspace_id', 'external_id'] },
    ],
    foreign: [
        { name: 'scim_users_workspace_id_foreign', columns: ['workspace_id'], on: 'workspaces', references: ['id'], onDelete: 'cascade' },
        { name: 'scim_users_user_id_foreign', columns: ['user_id'], on: 'users', references: ['id'], onDelete: 'cascade' },
    ],
};

export const SCIM_GROUPS: TableSpec = {
    name: 'scim_groups',
    columns: [
        { name: 'id', type: 'bigIncrements' },
        { name: 'uuid', type: 'uuid' },
        { name: 'workspace_id', type: 'bigInteger', unsigned: true },
        { name: 'external_id', type: 'string', length: 255, nullable: true },
        { name: 'display_name', type: 'string', length: 255 },
        { name: 'display_name_key', type: 'string', length: 255 },
        { name: 'created_at', type: 'timestamp', nullable: true },
        { name: 'updated_at', type: 'timestamp', nullable: true },
    ],
    indexes: [
        { name: 'scim_groups_uuid_unique', columns: ['uuid'], unique: true },
        { name: 'scim_groups_workspace_id_display_name_key_unique', columns: ['workspace_id', 'display_name_key'], unique: true },
        { name: 'scim_groups_workspace_id_external_id_index', columns: ['workspace_id', 'external_id'] },
    ],
    foreign: [{ name: 'scim_groups_workspace_id_foreign', columns: ['workspace_id'], on: 'workspaces', references: ['id'], onDelete: 'cascade' }],
};

export const SCIM_GROUP_MEMBERS: TableSpec = {
    name: 'scim_group_members',
    columns: [
        { name: 'scim_group_id', type: 'bigInteger', unsigned: true },
        { name: 'scim_user_id', type: 'bigInteger', unsigned: true },
        { name: 'created_at', type: 'timestamp', nullable: true },
    ],
    primary: ['scim_group_id', 'scim_user_id'],
    indexes: [{ name: 'scim_group_members_scim_user_id_index', columns: ['scim_user_id'] }],
    foreign: [
        { name: 'scim_group_members_scim_group_id_foreign', columns: ['scim_group_id'], on: 'scim_groups', references: ['id'], onDelete: 'cascade' },
        { name: 'scim_group_members_scim_user_id_foreign', columns: ['scim_user_id'], on: 'scim_users', references: ['id'], onDelete: 'cascade' },
    ],
};

/** The baseline's workspaces, which a SQLite rebuild on the way down goes back to (keeping later columns but these). */
const WORKSPACES = baselineTables.find((table) => table.name === 'workspaces')!;

const WORKSPACES_SCIM_DEFAULT_CUSTOM_ROLE_FOREIGN: ForeignSpec = {
    name: 'workspaces_scim_default_custom_role_id_foreign',
    columns: ['scim_default_custom_role_id'],
    on: 'workspace_custom_roles',
    references: ['id'],
    onDelete: 'set null',
};

export const createScimProvisioning: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'workspaces')) || !(await hasTable(db, 'users')) || !(await hasTable(db, 'workspace_custom_roles'))) return;

        for (const spec of [WORKSPACE_SCIM_TOKENS, SCIM_USERS, SCIM_GROUPS, SCIM_GROUP_MEMBERS]) {
            if (!(await hasTable(db, spec.name))) await createTable(db, spec);
        }
        if (!(await hasColumn(db, 'workspaces', 'scim_default_role'))) {
            await addColumns(db, 'workspaces', [WORKSPACES_SCIM_DEFAULT_ROLE]);
        }
        if (!(await hasColumn(db, 'workspaces', 'scim_default_custom_role_id'))) {
            await addColumns(db, 'workspaces', [WORKSPACES_SCIM_DEFAULT_CUSTOM_ROLE_ID], [WORKSPACES_SCIM_DEFAULT_CUSTOM_ROLE_FOREIGN]);
        }
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        if (await hasColumn(db, 'workspaces', 'scim_default_custom_role_id')) {
            await withoutForeignKeys(db, () => dropConstrainedForeignId(db, 'workspaces', 'scim_default_custom_role_id', WORKSPACES));
        }
        if (await hasColumn(db, 'workspaces', 'scim_default_role')) await dropColumns(db, 'workspaces', ['scim_default_role']);

        await dropTableIfExists(db, 'scim_group_members');
        await dropTableIfExists(db, 'scim_groups');
        await dropTableIfExists(db, 'scim_users');
        await dropTableIfExists(db, 'workspace_scim_tokens');
    },
};
