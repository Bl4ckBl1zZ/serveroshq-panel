/** App\Mcp\Tools\BackupTools: backups, where they go and restoring them. */
import type { ToolGroup } from '../ToolGroup';
import { AddBackupDestination } from './Backup/AddBackupDestination';
import { CheckBackupDestination } from './Backup/CheckBackupDestination';
import { ListBackupDestinations } from './Backup/ListBackupDestinations';
import { ListBackups } from './Backup/ListBackups';
import { RemoveBackupDestination } from './Backup/RemoveBackupDestination';
import { RestoreBackup } from './Backup/RestoreBackup';
import { RunBackup } from './Backup/RunBackup';
import { UpdateBackupSettings } from './Backup/UpdateBackupSettings';

export const BackupTools: ToolGroup = {
    phpClass: 'App\\Mcp\\Tools\\BackupTools',
    tools: () => [ListBackups, ListBackupDestinations, AddBackupDestination, CheckBackupDestination, RemoveBackupDestination, RunBackup, RestoreBackup, UpdateBackupSettings],
};
