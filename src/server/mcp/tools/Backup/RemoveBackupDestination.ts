/** App\Mcp\Tools\Backup\RemoveBackupDestination (remove_backup_destination). */
import { BackupDestinations } from '@/server/support/Backups/BackupDestinations';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { BackupView } from './BackupView';

export class RemoveBackupDestination extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Backup\\RemoveBackupDestination';

    private readonly destinations = BackupDestinations.make();

    name(): string {
        return 'remove_backup_destination';
    }

    title(): string {
        return 'Remove a backup destination';
    }

    description(): string {
        return (
            'Removes a backup destination, as the Backups page’s Remove does. Machines that sent their backups there stop backing up until they get another destination (update_backup_settings). Backups already in the bucket or on the machine are left there; for a machine, the key ServerOS used to send to it stops working. ' +
            'Can’t be undone: ask the person first, then pass confirm set to the destination’s name exactly.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                destination: Schema.string('The backup destination: its id or name (list_backup_destinations shows them).', null, 120),
                confirm: Schema.confirm('the destination’s name'),
            },
            ['destination', 'confirm'],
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
            destination: ['required', 'max:120', BackupView.reference()],
            confirm: ['nullable', 'string', 'max:200'],
        } as never);
        const destination = await BackupView.findDestination(context, data.destination);

        const given = data.confirm ?? null;
        if (typeof given !== 'string' || given.trim() === '') {
            throw new ToolError(
                `This can’t be undone. Check with the person first, then call again with confirm set to the destination’s name exactly: “${destination.name}”.`,
            );
        }
        if (given.trim() !== destination.name) {
            throw new ToolError(`confirm doesn’t match. It must be the destination’s name exactly: “${destination.name}”. Nothing was changed.`);
        }

        const stopped = (await destination.machines().orderBy('name').pluck('name')) as string[];
        const removed = { id: destination.id, name: destination.name, type: destination.type, where: await destination.describe() };
        await this.destinations.remove(destination, context.user);
        await context.record('backup_destination.remove', destination.name);

        return {
            removed,
            machinesStopped: stopped,
            note:
                `Removed ${removed.name}. Backups already there are untouched.` +
                (stopped.length === 0 ? '' : ' These machines no longer back up until they get another destination: ' + stopped.join(', ') + '.'),
        };
    }
}
