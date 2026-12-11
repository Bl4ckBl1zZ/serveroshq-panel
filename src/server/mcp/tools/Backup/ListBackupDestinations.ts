/** App\Mcp\Tools\Backup\ListBackupDestinations (list_backup_destinations). */
import { sql } from 'kysely';
import { Backup } from '@/server/models/Backup';
import { rawDb } from '@/server/orm/db';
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
            'Secret keys, storage endpoints and SSH keys are never shown; a bucket’s access key shows only its last 4 characters (accessKey). add_backup_destination, check_backup_destination and remove_backup_destination add, test and remove them; editing one is on the Backups page.'
        );
    }

    async handle(context: McpContext): Promise<Record<string, unknown>> {
        const workspace = context.workspace;
        const machines = await workspace.machines().orderBy('name').get();
        const destinations = await workspace.backupDestinations().with('machine').orderBy('name').get();

        // max(id) per destination, from the workspace's machines.
        const latest = new Map<number, Backup>();
        if (destinations.length > 0 && machines.length > 0) {
            const ids = await rawDb()
                .selectFrom('backups')
                .where(
                    'backup_destination_id',
                    'in',
                    destinations.map((d) => d.id),
                )
                .where(
                    'machine_id',
                    'in',
                    machines.map((m) => m.id),
                )
                .groupBy('backup_destination_id')
                .select(sql<number>`max(id)`.as('id'))
                .execute();
            const rows = await Backup.query()
                .whereKey(ids.map((row) => Number(row.id)))
                .with('machine')
                .get();
            for (const backup of rows) latest.set(Number(backup.backup_destination_id), backup);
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
