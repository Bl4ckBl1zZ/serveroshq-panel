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

/** machines.other_processes (2027_01_06_000100_add_other_processes_to_machines). */
export const MACHINES_OTHER_PROCESSES: ColumnSpec = { name: 'other_processes', type: 'json', nullable: true };

export const LATER_COLUMNS: Readonly<Record<string, readonly ColumnSpec[]>> = {
    machines: [MACHINES_RESTARTS, MACHINES_OTHER_PROCESSES],
};
