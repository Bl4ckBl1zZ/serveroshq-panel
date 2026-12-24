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

/** machines.other_processes (2027_01_06_000100_add_other_processes_to_machines). */
export const MACHINES_OTHER_PROCESSES: ColumnSpec = { name: 'other_processes', type: 'json', nullable: true };

/** machines.deploy_secrets (2027_01_07_000100_add_deploy_secrets_to_machines). */
export const MACHINES_DEPLOY_SECRETS: ColumnSpec = { name: 'deploy_secrets', type: 'boolean', default: '0' };

/** machines.deploy_secrets_path (2027_01_07_000200_add_deploy_secrets_path_to_machines). */
export const MACHINES_DEPLOY_SECRETS_PATH: ColumnSpec = { name: 'deploy_secrets_path', type: 'boolean', default: '0' };

/** workspaces.require_sso (2027_01_06_001000_create_sso_tables). */
export const WORKSPACES_REQUIRE_SSO: ColumnSpec = { name: 'require_sso', type: 'boolean', default: '0' };

/** users.sessions_ended_at (2027_01_06_001400_add_sessions_ended_at_to_users). */
export const USERS_SESSIONS_ENDED_AT: ColumnSpec = { name: 'sessions_ended_at', type: 'bigInteger', unsigned: true, nullable: true };

export const USERS_APPEARANCE: readonly ColumnSpec[] = [
    { name: 'appearance', type: 'string', length: 16, nullable: true },
    { name: 'appearance_version', type: 'integer', unsigned: true, default: '0' },
];

/** workspaces.scim_default_role (2027_01_06_002000_create_scim_provisioning). */
export const WORKSPACES_SCIM_DEFAULT_ROLE: ColumnSpec = { name: 'scim_default_role', type: 'string', length: 16, default: 'member' };

/** workspaces.scim_default_custom_role_id (2027_01_06_002000_create_scim_provisioning). A SQLite rebuild keeps the column, not its foreign key. */
export const WORKSPACES_SCIM_DEFAULT_CUSTOM_ROLE_ID: ColumnSpec = { name: 'scim_default_custom_role_id', type: 'bigInteger', unsigned: true, nullable: true };

/** workflows.agent_access (2027_01_06_003000_add_agent_access_to_workflows). */
export const WORKFLOWS_AGENT_ACCESS: ColumnSpec = { name: 'agent_access', type: 'string', length: 8, default: 'off' };

/** workflow_runs.agent (2027_01_06_003000_add_agent_access_to_workflows). */
export const WORKFLOW_RUNS_AGENT: ColumnSpec = { name: 'agent', type: 'json', nullable: true };

/** machines.backup_keep (2027_01_07_000000_add_backup_keep_to_machines). */
export const MACHINES_BACKUP_KEEP: ColumnSpec = { name: 'backup_keep', type: 'smallInteger', unsigned: true, default: '7' };

/** machines.backup_kept_from (2027_01_07_000100_add_backup_kept_from_to_machines). */
export const MACHINES_BACKUP_KEPT_FROM: ColumnSpec = { name: 'backup_kept_from', type: 'json', nullable: true };

/** backups.keep (2027_01_07_000200_add_keep_to_backups). */
export const BACKUPS_KEEP: ColumnSpec = { name: 'keep', type: 'smallInteger', unsigned: true, nullable: true };

/** backups.failed_after_snapshot (2027_01_07_000300_add_failed_after_snapshot_to_backups). */
export const BACKUPS_FAILED_AFTER_SNAPSHOT: ColumnSpec = { name: 'failed_after_snapshot', type: 'boolean', default: '0' };

/** machine_package_updates.services (2027_01_07_001100_add_update_restarts_and_protected_services). */
export const MACHINE_PACKAGE_UPDATES_SERVICES: ColumnSpec = { name: 'services', type: 'json', nullable: true };

/** machines.protected_services (2027_01_07_001100_add_update_restarts_and_protected_services). */
export const MACHINES_PROTECTED_SERVICES: ColumnSpec = { name: 'protected_services', type: 'json', nullable: true };

/** machine_policies.protected_services (2027_01_07_001100_add_update_restarts_and_protected_services). */
export const MACHINE_POLICIES_PROTECTED_SERVICES: ColumnSpec = { name: 'protected_services', type: 'json', nullable: true };

/** machine_policies.docker_cleanup (2027_01_13_000000_add_docker_cleanup_to_machine_policies). */
export const MACHINE_POLICIES_DOCKER_CLEANUP: ColumnSpec = { name: 'docker_cleanup', type: 'boolean', default: '1' };

/** package_rollout_machines.held_back (2027_01_07_001100_add_update_restarts_and_protected_services). */
export const PACKAGE_ROLLOUT_MACHINES_HELD_BACK: ColumnSpec = { name: 'held_back', type: 'json', nullable: true };

/** package_rollout_machines.restarts (2027_01_07_001100_add_update_restarts_and_protected_services). */
export const PACKAGE_ROLLOUT_MACHINES_RESTARTS: ColumnSpec = { name: 'restarts', type: 'json', nullable: true };

/** imports.moved_at (2027_01_07_004950_create_import_items_table). */
export const IMPORTS_MOVED_AT: ColumnSpec = { name: 'moved_at', type: 'timestamp', nullable: true };

/** import_items.data_state, data_job_id, data_note, data_at and data_adopted (2027_01_07_005100_add_data_to_import_items). */
export const IMPORT_ITEMS_DATA: readonly ColumnSpec[] = [
    { name: 'data_state', type: 'string', length: 16, nullable: true },
    { name: 'data_job_id', type: 'string', length: 36, nullable: true },
    { name: 'data_note', type: 'text', nullable: true },
    { name: 'data_at', type: 'timestamp', nullable: true },
    { name: 'data_adopted', type: 'string', length: 191, nullable: true },
];

/** users.marketing_emails_at (2027_01_12_000000_add_marketing_emails_at_to_users_table). */
export const USERS_MARKETING_EMAILS_AT: ColumnSpec = { name: 'marketing_emails_at', type: 'timestamp', nullable: true };

/** users.blur_ips (2027_01_15_000000_add_blur_ips_to_users_table). */
export const USERS_BLUR_IPS: ColumnSpec = { name: 'blur_ips', type: 'boolean', default: '0' };

/** users.dashboard_design (2027_01_18_000000_add_dashboard_design_to_users_table). */
export const USERS_DASHBOARD_DESIGN: ColumnSpec = { name: 'dashboard_design', type: 'string', length: 16, nullable: true };

export const DAEMON_JOBS_ACKNOWLEDGED_AT: ColumnSpec = { name: 'acknowledged_at', type: 'timestamp', nullable: true };

export const PANEL_UPDATES_RUN_AT: ColumnSpec = { name: 'run_at', type: 'timestamp', nullable: true };

export const INSTALL_OFFSITE: ColumnSpec[] = [
    { name: 'backup_destination_id', type: 'bigInteger', unsigned: true, nullable: true },
    { name: 'backup_offsite_keep', type: 'smallInteger', unsigned: true, default: '14' },
    { name: 'backup_public_key', type: 'string', length: 64, nullable: true },
    { name: 'backup_public_key_pending', type: 'string', length: 64, nullable: true },
    { name: 'backup_offsite_since', type: 'timestamp', nullable: true },
    { name: 'backup_offsite_at', type: 'timestamp', nullable: true },
    { name: 'backup_offsite_failed_at', type: 'timestamp', nullable: true },
    { name: 'backup_offsite_error', type: 'string', length: 500, nullable: true },
];

export const LATER_COLUMNS: Readonly<Record<string, readonly ColumnSpec[]>> = {
    backups: [BACKUPS_KEEP, BACKUPS_FAILED_AFTER_SNAPSHOT],
    install_identity: INSTALL_OFFSITE,
    imports: [IMPORTS_MOVED_AT],
    import_items: IMPORT_ITEMS_DATA,
    machine_package_updates: [MACHINE_PACKAGE_UPDATES_SERVICES],
    machine_policies: [MACHINE_POLICIES_PROTECTED_SERVICES, MACHINE_POLICIES_DOCKER_CLEANUP],
    machines: [MACHINES_RESTARTS, MACHINES_OTHER_PROCESSES, MACHINES_BACKUP_KEEP, MACHINES_BACKUP_KEPT_FROM, MACHINES_DEPLOY_SECRETS, MACHINES_DEPLOY_SECRETS_PATH, MACHINES_PROTECTED_SERVICES],
    package_rollout_machines: [PACKAGE_ROLLOUT_MACHINES_HELD_BACK, PACKAGE_ROLLOUT_MACHINES_RESTARTS],
    daemon_jobs: [DAEMON_JOBS_ACKNOWLEDGED_AT],
    panel_updates: [PANEL_UPDATES_RUN_AT],
    users: [USERS_SESSIONS_ENDED_AT, ...USERS_APPEARANCE, USERS_MARKETING_EMAILS_AT, USERS_BLUR_IPS, USERS_DASHBOARD_DESIGN],
    workflows: [WORKFLOWS_HOST_CONTROL, WORKFLOWS_AGENT_ACCESS],
    workflow_runs: [WORKFLOWS_HOST_CONTROL, WORKFLOW_RUNS_AGENT],
    workspaces: [WORKSPACES_REQUIRE_SSO, WORKSPACES_SCIM_DEFAULT_ROLE, WORKSPACES_SCIM_DEFAULT_CUSTOM_ROLE_ID],
};
