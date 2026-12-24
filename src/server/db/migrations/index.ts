/**
 * Every migration, by name (Laravel's database/migrations directory). Kysely runs
 * them in name order, so name new ones `YYYY_MM_DD_HHMMSS_what_it_does` after the
 * baseline and add them here:
 *
 *   import { addFooToBars } from './2027_02_01_000000_add_foo_to_bars';
 *   export const migrations = { ..., '2027_02_01_000000_add_foo_to_bars': addFooToBars };
 *
 * A migration gets a `Kysely<any>`; use `dialectOf(db)` where SQL differs per driver
 * and keep the schema identical on sqlite, pgsql and mysql.
 * Imported statically (not read from disk) so it works bundled and in tests.
 */
import type { Migration } from 'kysely/migration';
import { baseline } from './2027_01_01_000001_baseline';
import { addAuthMountToOpenbaoIntegrations } from './2027_01_02_000000_add_auth_mount_to_openbao_integrations';
import { indexAppRemotesJobId } from './2027_01_02_000100_index_app_remotes_job_id';
import { addRestartsToMachines } from './2027_01_02_000200_add_restarts_to_machines';
import { createExternalServices } from './2027_01_03_000000_create_external_services';
import { addLoginsToExternalServices } from './2027_01_03_000100_add_logins_to_external_services';
import { createRailwayServices } from './2027_01_04_000000_create_railway_services';
import { moveServiceGroupsToWorkspaces } from './2027_01_05_000000_move_service_groups_to_workspaces';
import { addHostControlToWorkflows } from './2027_01_06_000000_add_host_control_to_workflows';
import { addOtherProcessesToMachines } from './2027_01_06_000100_add_other_processes_to_machines';
import { createSsoTables } from './2027_01_06_001000_create_sso_tables';
import { completeSso } from './2027_01_06_001100_complete_sso';
import { clearUnsafeSsoUrls } from './2027_01_06_001200_clear_unsafe_sso_urls';
import { giveSsoConnectionsTheirOwnRedirectUri } from './2027_01_06_001300_give_sso_connections_their_own_redirect_uri';
import { addSessionsEndedAtToUsers } from './2027_01_06_001400_add_sessions_ended_at_to_users';
import { addCeilingToWorkspaceSsoConnections } from './2027_01_06_001500_add_ceiling_to_workspace_sso_connections';
import { addProvedTrustToWorkspaceSsoConnections } from './2027_01_06_001600_add_proved_trust_to_workspace_sso_connections';
import { createScimProvisioning } from './2027_01_06_002000_create_scim_provisioning';
import { addCeilingToWorkspaceScimTokens } from './2027_01_06_002100_add_ceiling_to_workspace_scim_tokens';
import { addAgentAccessToWorkflows } from './2027_01_06_003000_add_agent_access_to_workflows';
import { createAppLoadBalancers } from './2027_01_06_011000_create_app_load_balancers';
import { createAppElasticNodes } from './2027_01_06_011100_create_app_elastic_nodes';
import { addBackupKeepToMachines } from './2027_01_07_000000_add_backup_keep_to_machines';
import { createNetbirdTables } from './2027_01_07_000000_create_netbird_tables';
import { addBackupKeptFromToMachines } from './2027_01_07_000100_add_backup_kept_from_to_machines';
import { addDeploySecretsToMachines } from './2027_01_07_000100_add_deploy_secrets_to_machines';
import { addDeploySecretsPathToMachines } from './2027_01_07_000200_add_deploy_secrets_path_to_machines';
import { addKeepToBackups } from './2027_01_07_000200_add_keep_to_backups';
import { addFailedAfterSnapshotToBackups } from './2027_01_07_000300_add_failed_after_snapshot_to_backups';
import { addUpdateRestartsAndProtectedServices } from './2027_01_07_001100_add_update_restarts_and_protected_services';
import { createImportItemsTable } from './2027_01_07_004950_create_import_items_table';
import { addDataToImportItems } from './2027_01_07_005100_add_data_to_import_items';
import { addOffsiteToInstallIdentity } from './2027_01_08_000000_add_offsite_to_install_identity';
import { addAcknowledgedAtToDaemonJobs } from './2027_01_09_000000_add_acknowledged_at_to_daemon_jobs';
import { addRunAtToPanelUpdates } from './2027_01_10_000000_add_run_at_to_panel_updates';
import { addAppearanceToUsers } from './2027_01_11_000000_add_appearance_to_users_table';
import { addLookupIndexes } from './2027_01_11_000001_add_lookup_indexes';
import { addLogCountHours } from './2027_01_11_000002_add_log_count_hours';
import { addMarketingEmailsAtToUsers } from './2027_01_12_000000_add_marketing_emails_at_to_users_table';
import { addDockerCleanupToMachinePolicies } from './2027_01_13_000000_add_docker_cleanup_to_machine_policies';
import { addDashboardPerformanceIndexes } from './2027_01_14_000000_add_dashboard_performance_indexes';
import { addBlurIpsToUsers } from './2027_01_15_000000_add_blur_ips_to_users_table';
import { widenLegacyTagNames } from './2027_01_16_000000_widen_legacy_tag_names';
import { createMachineMovesTables } from './2027_01_17_000000_create_machine_moves_tables';
import { addDashboardDesignToUsers } from './2027_01_18_000000_add_dashboard_design_to_users_table';

export const BASELINE_MIGRATION = '2027_01_01_000001_baseline';

export const migrations: Record<string, Migration> = {
    [BASELINE_MIGRATION]: baseline,
    '2027_01_02_000000_add_auth_mount_to_openbao_integrations': addAuthMountToOpenbaoIntegrations,
    '2027_01_02_000100_index_app_remotes_job_id': indexAppRemotesJobId,
    '2027_01_02_000200_add_restarts_to_machines': addRestartsToMachines,
    '2027_01_03_000000_create_external_services': createExternalServices,
    '2027_01_03_000100_add_logins_to_external_services': addLoginsToExternalServices,
    '2027_01_04_000000_create_railway_services': createRailwayServices,
    '2027_01_05_000000_move_service_groups_to_workspaces': moveServiceGroupsToWorkspaces,
    '2027_01_06_000000_add_host_control_to_workflows': addHostControlToWorkflows,
    '2027_01_06_000100_add_other_processes_to_machines': addOtherProcessesToMachines,
    '2027_01_06_001000_create_sso_tables': createSsoTables,
    '2027_01_06_001100_complete_sso': completeSso,
    '2027_01_06_001200_clear_unsafe_sso_urls': clearUnsafeSsoUrls,
    '2027_01_06_001300_give_sso_connections_their_own_redirect_uri': giveSsoConnectionsTheirOwnRedirectUri,
    '2027_01_06_001400_add_sessions_ended_at_to_users': addSessionsEndedAtToUsers,
    '2027_01_06_001500_add_ceiling_to_workspace_sso_connections': addCeilingToWorkspaceSsoConnections,
    '2027_01_06_001600_add_proved_trust_to_workspace_sso_connections': addProvedTrustToWorkspaceSsoConnections,
    '2027_01_06_002000_create_scim_provisioning': createScimProvisioning,
    '2027_01_06_002100_add_ceiling_to_workspace_scim_tokens': addCeilingToWorkspaceScimTokens,
    '2027_01_06_003000_add_agent_access_to_workflows': addAgentAccessToWorkflows,
    '2027_01_06_011000_create_app_load_balancers': createAppLoadBalancers,
    '2027_01_06_011100_create_app_elastic_nodes': createAppElasticNodes,
    '2027_01_07_000000_add_backup_keep_to_machines': addBackupKeepToMachines,
    '2027_01_07_000000_create_netbird_tables': createNetbirdTables,
    '2027_01_07_000100_add_backup_kept_from_to_machines': addBackupKeptFromToMachines,
    '2027_01_07_000100_add_deploy_secrets_to_machines': addDeploySecretsToMachines,
    '2027_01_07_000200_add_deploy_secrets_path_to_machines': addDeploySecretsPathToMachines,
    '2027_01_07_000200_add_keep_to_backups': addKeepToBackups,
    '2027_01_07_000300_add_failed_after_snapshot_to_backups': addFailedAfterSnapshotToBackups,
    '2027_01_07_001100_add_update_restarts_and_protected_services': addUpdateRestartsAndProtectedServices,
    '2027_01_07_004950_create_import_items_table': createImportItemsTable,
    '2027_01_07_005100_add_data_to_import_items': addDataToImportItems,
    '2027_01_08_000000_add_offsite_to_install_identity': addOffsiteToInstallIdentity,
    '2027_01_09_000000_add_acknowledged_at_to_daemon_jobs': addAcknowledgedAtToDaemonJobs,
    '2027_01_10_000000_add_run_at_to_panel_updates': addRunAtToPanelUpdates,
    '2027_01_11_000000_add_appearance_to_users_table': addAppearanceToUsers,
    '2027_01_11_000001_add_lookup_indexes': addLookupIndexes,
    '2027_01_11_000002_add_log_count_hours': addLogCountHours,
    '2027_01_12_000000_add_marketing_emails_at_to_users_table': addMarketingEmailsAtToUsers,
    '2027_01_13_000000_add_docker_cleanup_to_machine_policies': addDockerCleanupToMachinePolicies,
    '2027_01_14_000000_add_dashboard_performance_indexes': addDashboardPerformanceIndexes,
    '2027_01_15_000000_add_blur_ips_to_users_table': addBlurIpsToUsers,
    '2027_01_16_000000_widen_legacy_tag_names': widenLegacyTagNames,
    '2027_01_17_000000_create_machine_moves_tables': createMachineMovesTables,
    '2027_01_18_000000_add_dashboard_design_to_users_table': addDashboardDesignToUsers,
};
