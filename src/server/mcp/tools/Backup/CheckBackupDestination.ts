/** App\Mcp\Tools\Backup\CheckBackupDestination (check_backup_destination). */
import { BackupDestinations } from '@/server/support/Backups/BackupDestinations';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { BackupView } from './BackupView';

export class CheckBackupDestination extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Backup\\CheckBackupDestination';

    static override notAudited = 'Uploads a test file to the bucket or looks at the machine; nothing in the panel changes';

    private readonly destinations = BackupDestinations.make();

    name(): string {
        return 'check_backup_destination';
    }

    title(): string {
        return 'Check a backup destination';
    }

    description(): string {
        return (
            'Checks that backups can go to a destination now. A bucket (type s3) gets a small test upload with its saved keys, as when it was added, and you get back why it was turned down if it was: wrong keys, no such bucket, a wrong region or an endpoint that can’t be reached. ' +
            'A machine (type machine) is checked for being set up and online. ok is true when backups can go there; problem says why not. Nothing about the destination changes.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                destination: Schema.string('The backup destination: its id or name (list_backup_destinations shows them).', null, 120),
            },
            ['destination'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { destination: ['required', 'max:120', BackupView.reference()] } as never);
        const destination = await BackupView.findDestination(context, data.destination);
        await BackupView.throttle(context, 'check', 'That’s a lot of checks in a minute.');

        const problem = await this.destinations.check(destination);
        await destination.load('machine');

        return {
            ok: problem === null,
            problem,
            destination: await BackupView.destination(destination, await context.workspace.machines().get()),
            note:
                problem !== null
                    ? `Backups can’t go to ${destination.name} right now: ${problem}`
                    : destination.type === 's3'
                      ? `${destination.name} took a test upload.`
                      : `${destination.name} is set up and online.`,
        };
    }
}
