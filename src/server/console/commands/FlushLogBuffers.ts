/** app/Console/Commands/FlushLogBuffers.php: `logs:flush-buffers`, every minute. */
import { Command, type CommandContext } from '@/server/console/Command';
import { WorkspaceLogStore } from '@/server/models/WorkspaceLogStore';
import { LogBuffer } from '@/server/support/Logs/LogBuffer';
import { LogIngest } from '@/server/support/Logs/LogIngest';
import { LogStore } from '@/server/support/Logs/LogStore';

export const signature = 'logs:flush-buffers';

export const description = 'Write log lines buffered for unreachable workspace log stores to those stores';

export async function handle(cmd: CommandContext): Promise<number> {
    let delivered = 0;

    await WorkspaceLogStore.query()
        .where('enabled', true)
        .each(async (store: WorkspaceLogStore) => {
            const workspaceId = store.workspace_id;
            if ((await LogBuffer.size(workspaceId)) === 0) return;

            const connection = await LogStore.connection(workspaceId);
            let rows: Awaited<ReturnType<typeof LogBuffer.take>>;
            while ((rows = await LogBuffer.take(workspaceId, LogIngest.CHUNK)).length > 0) {
                try {
                    await LogIngest.write(connection, rows);
                } catch (e) {
                    await LogBuffer.restore(workspaceId, rows);
                    await LogIngest.failed(workspaceId, e);
                    cmd.warn(`Workspace ${workspaceId}: ${LogStore.reason(e)}`);

                    return;
                }
                delivered += rows.length;
            }
            await LogIngest.answered(workspaceId);
        });

    cmd.info(`Delivered ${delivered} buffered log lines.`);

    return Command.SUCCESS;
}
