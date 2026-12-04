/** App\Mcp\Tools\Backup\ListBackupDestinations (list_backup_destinations). */
import { Backup } from '@/server/models/Backup';
import type { McpContext } from '../../McpContext';
import { Tool } from '../../Tool';
import { BackupView } from './BackupView';

export class ListBackupDestinations extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Backup\\ListBackupDestinations';

    name(): string {
        return 'list_backup_destinations';
    }

    title(): string {
        return 'List backup destinations';
    }

    description(): string {
        return (
            'The places this workspace’s backups can go, as the Backups page’s Destinations tab lists them: an S3-compatible bucket (type s3, `where` like s3://bucket/prefix) or another of the workspace’s machines that receives them over SFTP (type machine, with receivingMachine). ' +
            'Each has its id and name (update_backup_settings takes either), status (ready, setting_up or failed, with statusMessage saying why), the machines that send their backups there with each one’s schedule, and the latest backup sent there. ' +
            'Access keys, secrets, storage endpoints and SSH keys are never shown. Destinations are added, edited and removed on the Backups page, since they need credentials.'
        );
    }

    async handle(context: McpContext): Promise<Record<string, unknown>> {
        const workspace = context.workspace;
        const machines = await workspace.machines().orderBy('name').get();
        const destinations = await workspace.backupDestinations().with('machine').orderBy('name').get();

        // max(id) per destination, from the workspace's machines.
        const latest = new Map<number, Backup>();
        const rows = await Backup.query()
            .whereIn(
                'backup_destination_id',
                destinations.map((d) => d.id),
            )
            .whereIn(
                'machine_id',
                machines.map((m) => m.id),
            )
            .with('machine')
            .orderByDesc('id')
            .get();
        for (const backup of rows) {
            const id = Number(backup.backup_destination_id);
            if (!latest.has(id)) latest.set(id, backup);
        }

        const out: Record<string, unknown>[] = [];
        for (const d of destinations) out.push(await BackupView.destination(d, machines, latest.get(d.id) ?? null));

        return {
            destinations: out,
            count: destinations.length,
            url: context.url('/backups'),
        };
    }
}
