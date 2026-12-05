/** App\Mcp\Tools\Backup\UpdateBackupSettings (update_backup_settings). */
import { SCHEDULES } from '@/server/http/controllers/BackupController';
import { Rule } from '@/server/laravel/validation';
import type { BackupDestination } from '@/server/models/BackupDestination';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { BackupRunner } from '@/server/support/Backups/BackupRunner';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { BackupView } from './BackupView';

export class UpdateBackupSettings extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Backup\\UpdateBackupSettings';

    static readonly NONE = 'none';

    private readonly runner = BackupRunner.make();

    name(): string {
        return 'update_backup_settings';
    }

    title(): string {
        return 'Change a machine’s backup schedule or destination';
    }

    description(): string {
        return (
            'Sets where a machine’s backups go and how often they run, as the Backups page’s Machines tab does. ' +
            'destination: a backup destination’s id or name (list_backup_destinations shows them), or "' +
            UpdateBackupSettings.NONE +
            '" to stop sending backups anywhere (which also turns the schedule off). A machine can’t keep its own backups. ' +
            'schedule: off, daily or weekly; scheduled backups run once a day or week, at the first hourly check after they’re due. A schedule other than off needs a destination. ' +
            'Give either or both; what you leave out stays as it is, except that picking a destination for a machine that had none turns on daily backups unless you pass a schedule, as the page does. ' +
            'Returns the machine’s backup settings afterwards, whether anything changed, and whether it can back up now (a destination still being set up can’t take backups yet). run_backup backs it up straight away.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                machine: Schema.machine('The machine whose backups to set: its id or name.'),
                destination: Schema.string('The backup destination: its id or name, or "' + UpdateBackupSettings.NONE + '" for none.', null, 120),
                schedule: Schema.string('How often to back up on their own: off, daily or weekly.', SCHEDULES),
            },
            ['machine'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            machine: ['required', 'max:120', BackupView.reference()],
            destination: ['nullable', 'max:120', BackupView.reference()],
            schedule: ['nullable', 'string', Rule.in(SCHEDULES)],
        } as never);
        const isSet = (key: string) => data[key] !== null && data[key] !== undefined;
        if (!isSet('destination') && !isSet('schedule')) {
            throw new ToolError('Say what to change: a destination, a schedule, or both.');
        }

        const machine = await context.machine(data.machine);
        const hadDestination = machine.backup_destination_id !== null;
        const current = machine.backup_schedule ?? 'off';

        let destination: BackupDestination | null;
        if (!isSet('destination')) destination = await machine.related<BackupDestination | null>('backupDestination');
        else if (String(data.destination).trim().toLowerCase() === UpdateBackupSettings.NONE) destination = null;
        else destination = await BackupView.findDestination(context, data.destination);

        const schedule = isSet('schedule') ? String(data.schedule) : destination === null ? 'off' : !hadDestination && current === 'off' ? 'daily' : current;

        if (destination !== null && destination.machine_id === machine.id) {
            throw new ToolError("A machine can't keep its own backups; pick somewhere else.");
        }
        if (destination === null && schedule !== 'off') {
            throw new ToolError('Choose where its backups go first.');
        }

        machine.forceFill({
            backup_destination_id: destination?.id ?? null,
            backup_schedule: schedule,
        });
        const changed = machine.isDirty(['backup_destination_id', 'backup_schedule']);
        await machine.save();
        if (changed) {
            await context.record('backups.schedule', machine.name, machine, { schedule, destination: destination?.name ?? null });
        } else {
            AuditContext.nothingChanged();
        }
        machine.setRelation('backupDestination', destination);

        return {
            machine: await BackupView.machine(machine, this.runner, context),
            changed,
            note: this.note(destination, schedule),
        };
    }

    private note(destination: BackupDestination | null, schedule: string): string | null {
        if (destination !== null && destination.status !== 'ready') {
            return `${destination.name} isn't ready yet (${destination.status}), so backups can’t go there until it is. list_backup_destinations shows its status.`;
        }
        if (destination !== null && schedule === 'off') {
            return `Backups go to ${destination.name} when you run one (run_backup); none run on a schedule.`;
        }

        return null;
    }
}
