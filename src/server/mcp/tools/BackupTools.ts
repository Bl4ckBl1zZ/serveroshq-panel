/** App\Mcp\Tools\BackupTools: backups, where they go and restoring them. */
import type { ToolGroup } from '../ToolGroup';
import { ListBackupDestinations } from './Backup/ListBackupDestinations';
import { ListBackups } from './Backup/ListBackups';
import { RestoreBackup } from './Backup/RestoreBackup';
import { RunBackup } from './Backup/RunBackup';
import { UpdateBackupSettings } from './Backup/UpdateBackupSettings';

export const BackupTools: ToolGroup = {
    phpClass: 'App\\Mcp\\Tools\\BackupTools',
    tools: () => [ListBackups, ListBackupDestinations, RunBackup, RestoreBackup, UpdateBackupSettings],
};
