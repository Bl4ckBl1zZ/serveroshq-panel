/** App\Mcp\Tools\Backup\RestoreBackup (restore_backup). */
import { Backup } from '@/server/models/Backup';
import type { Machine } from '@/server/models/Machine';
import { BackupRunner } from '@/server/support/Backups/BackupRunner';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { BackupView } from './BackupView';

export class RestoreBackup extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Backup\\RestoreBackup';

    private readonly runner = BackupRunner.make();

    name(): string {
        return 'restore_backup';
    }

    title(): string {
        return 'Restore a backup';
    }

    description(): string {
        return (
            'Restores a service’s data from one of its backups (list_backups gives the ids, and canRestore says which can be), as the Backups page’s Restore does. Whatever the service has now is replaced: rows written, files changed and uploads since that backup are lost, and databases may be briefly unavailable. ' +
            'Before restoring, the machine takes a snapshot of the data as it is, which shows in list_backups with trigger pre-restore: restoring that one undoes this. Only the newest backups of each service are still on the machine to restore from (its keep: ' +
            BackupRunner.KEPT_ON_MACHINE +
            ' unless update_backup_settings changed it). On a daemon that can’t be told how many to keep, the oldest of those can’t be restored either, since the snapshot taken before a restore would remove it first: ' +
            (BackupRunner.KEPT_ON_MACHINE - 1) +
            ' can. canRestore and cannotRestore in list_backups say which. Older ones are only at the destination, which isn’t supported yet. ' +
            'Tell the person which service, which backup (its time) and that newer data will be replaced, get their go-ahead, then pass confirm set to the service’s name (serviceName) exactly. Runs as a job: pass wait (up to 25 seconds), then follow it with get_job or list_backups (lastRestore).'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                backup: Schema.integer('The backup’s id, from list_backups.', 1),
                confirm: Schema.confirm('the service’s name (serviceName in list_backups)'),
                wait: Schema.integer('Seconds to wait for the restore to finish before answering (0–25, default 0). It keeps running either way.', 0, McpContext.MAX_WAIT_SECONDS),
            },
            ['backup', 'confirm'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            backup: ['required', 'integer', 'min:1'],
            confirm: ['nullable', 'string', 'max:200'],
            wait: ['sometimes', 'integer', 'min:0', 'max:' + McpContext.MAX_WAIT_SECONDS],
        } as never);

        const backup = await Backup.query().with('machine').find(Math.trunc(Number(data.backup)));
        const machine = backup === null ? null : await backup.related<Machine>('machine');
        if (backup === null || machine === null || machine.workspace_id !== context.workspace.id) {
            throw new ToolError(`No backup #${String(data.backup)} in ${context.workspace.name}. list_backups shows them.`);
        }
        if ((data.confirm ?? null) !== backup.service_name) {
            throw new ToolError(
                `This replaces ${backup.service_name}’s data on ${machine.name} with the backup from ${backup.created_at?.format('j M Y, H:i') ?? ''}. Ask the person first, then pass confirm set to “${backup.service_name}” exactly.`,
            );
        }

        let job;
        try {
            job = await this.runner.restore(backup, context.user);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            throw new ToolError(`Can’t restore it: ${e.message}`);
        }
        await context.record('backup.restore', backup.service_name, machine, {
            from: backup.created_at?.format('j M Y, H:i') ?? null,
            undo: backup.trigger === 'pre-restore',
        });

        job = await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0)));
        await backup.refresh();

        return {
            backup: await BackupView.backup(backup),
            job: await Present.job(job, 10),
            note: 'When it finishes, the snapshot taken before it shows in list_backups as a pre-restore backup; restoring that undoes this.',
            url: context.url('/backups'),
        };
    }
}
