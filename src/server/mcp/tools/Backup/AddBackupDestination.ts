/** App\Mcp\Tools\Backup\AddBackupDestination (add_backup_destination). */
import { Rule, ValidationException } from '@/server/laravel/validation';
import { BackupDestination } from '@/server/models/BackupDestination';
import { BackupDestinations } from '@/server/support/Backups/BackupDestinations';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { BackupView } from './BackupView';

export class AddBackupDestination extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Backup\\AddBackupDestination';

    private readonly destinations = BackupDestinations.make();

    name(): string {
        return 'add_backup_destination';
    }

    title(): string {
        return 'Add a backup destination';
    }

    description(): string {
        return (
            'Adds a place for this workspace’s backups to go, as the Backups page’s Add destination does. ' +
            'type s3: an S3-compatible bucket (AWS, R2, B2, Tigris, MinIO). Give endpoint (the host, like s3.eu-west-2.amazonaws.com), region (auto for R2), bucket, access_key and secret_key; path_style for MinIO and other hosts that want the bucket in the path; prefix for a folder in the bucket. ServerOS uploads a small test file first and only adds the bucket if that works, saying why when it doesn’t. ' +
            'type machine: another of the workspace’s machines takes the backups over SFTP. Give machine; it must be online. It starts as setting_up and is ready once the machine has set up the receiver: list_backup_destinations shows its status. ' +
            'type is taken from what you give when left out. The secret key is never shown again, and the access key only by its last 4 characters. Then point machines at it with update_backup_settings.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                type: Schema.string('s3 for a bucket, machine for another machine.', [...BackupDestination.TYPES]),
                name: Schema.string('What to call it, like “R2 worlds”.', null, 60),
                endpoint: Schema.string('type s3: the storage host, like s3.eu-west-2.amazonaws.com or <account>.r2.cloudflarestorage.com.', null, 253),
                region: Schema.string('type s3: the bucket’s region, like eu-west-2. auto for R2.', null, 64),
                bucket: Schema.string('type s3: the bucket’s name.', null, 63),
                access_key: Schema.string('type s3: the access key id.', null, 200),
                secret_key: Schema.string('type s3: the secret access key. Write-only: it’s never shown again.', null, 200),
                path_style: Schema.boolean('type s3: put the bucket in the path (MinIO and some others) instead of the host. Default false.'),
                prefix: Schema.string('type s3: a folder in the bucket to keep backups under, like serveros.', null, 200),
                machine: Schema.machine('type machine: the machine that takes the backups, by id or name (list_machines shows them).'),
            },
            ['name'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const given = await this.validate(args, {
            type: ['nullable', 'string', Rule.in([...BackupDestination.TYPES])],
            machine: ['nullable', 'max:120', BackupView.reference()],
        } as never);
        const type = given.type !== null && given.type !== undefined ? String(given.type) : args.machine !== null && args.machine !== undefined ? 'machine' : 's3';
        await BackupView.throttle(context, 'add', 'That’s a lot of destinations added in a minute.');

        let destination: BackupDestination;
        try {
            if (type === 's3') {
                destination = await this.destinations.addS3(context.workspace, args);
            } else {
                const name = String((await this.validate(args, { name: ['required', 'string', 'max:60'] })).name);
                if (args.machine === null || args.machine === undefined) {
                    throw new ToolError('Say which machine takes the backups: its id or name.');
                }
                destination = await this.destinations.addMachine(context.workspace, name, await context.machine(args.machine), context.user);
            }
        } catch (e) {
            if (e instanceof ValidationException) throw AddBackupDestination.refusal(e);
            throw e;
        }

        await context.record('backup_destination.add', destination.name, null, { type });
        await destination.refresh();
        await destination.load('machine');

        return {
            destination: await BackupView.destination(destination, await context.workspace.machines().get()),
            note:
                type === 's3'
                    ? `Added ${destination.name}. A test upload went through. Point machines at it with update_backup_settings.`
                    : destination.status === 'failed'
                      ? `Added ${destination.name}, but setting it up failed: ${destination.status_message ?? ''}`
                      : `Setting up ${destination.name} to take backups. list_backup_destinations shows when it’s ready.`,
        };
    }

    /** A bucket or machine that turned us down is the answer, not bad arguments. */
    static refusal(e: ValidationException): ToolError {
        const errors = e.errors;
        for (const key of ['probe', 'machine_id']) {
            const first = errors[key]?.[0];
            if (first !== undefined) return new ToolError(String(first));
        }

        return new ToolError('Invalid arguments: ' + Object.values(errors).flat().join(' '));
    }
}
