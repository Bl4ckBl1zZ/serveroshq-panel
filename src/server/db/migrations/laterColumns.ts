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

/** workflows.host_control and workflow_runs.host_control (2027_01_06_000000_add_host_control_to_workflows). */
export const WORKFLOWS_HOST_CONTROL: ColumnSpec = { name: 'host_control', type: 'boolean', default: '1' };

export const LATER_COLUMNS: Readonly<Record<string, readonly ColumnSpec[]>> = {
    machines: [MACHINES_RESTARTS],
    workflows: [WORKFLOWS_HOST_CONTROL],
    workflow_runs: [WORKFLOWS_HOST_CONTROL],
};
