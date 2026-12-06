/**
 * Columns that migrations after the baseline add to the baseline's tables. A SQLite table
 * rebuild (alter.ts rebuildSqliteTable, e.g. a ported Laravel migration run again after
 * `migrate:rollback`) works from a baseline TableSpec, which doesn't know them: the rebuild
 * keeps each one the table has, so it isn't dropped with its data.
 *
 * Add a column here with the migration that adds it; take it out again if a later migration
 * drops it.
 */
import type { ColumnSpec } from './blueprint';

/** machines.restarts (2027_01_02_000200_add_restarts_to_machines). */
export const MACHINES_RESTARTS: ColumnSpec = { name: 'restarts', type: 'json', nullable: true };

/** workspaces.require_sso (2027_01_06_001000_create_sso_tables). */
export const WORKSPACES_REQUIRE_SSO: ColumnSpec = { name: 'require_sso', type: 'boolean', default: '0' };

/** users.sessions_ended_at (2027_01_06_001400_add_sessions_ended_at_to_users). */
export const USERS_SESSIONS_ENDED_AT: ColumnSpec = { name: 'sessions_ended_at', type: 'bigInteger', unsigned: true, nullable: true };

export const LATER_COLUMNS: Readonly<Record<string, readonly ColumnSpec[]>> = {
    machines: [MACHINES_RESTARTS],
    users: [USERS_SESSIONS_ENDED_AT],
    workspaces: [WORKSPACES_REQUIRE_SSO],
};
