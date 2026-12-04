/** app/Console/Commands/RunDueBackups.php: `backups:run-due`, hourly. */
import { Command, type CommandContext } from '@/server/console/Command';
import type { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { BackupRunner } from '@/server/support/Backups/BackupRunner';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';

export const signature = 'backups:run-due';

export const description = 'Back up machines whose daily or weekly backup is due';

const INTERVALS: Record<string, number> = { daily: 23, weekly: 6 * 24 + 23 };

export async function handle(cmd: CommandContext): Promise<number> {
    const runner = BackupRunner.make();
    const machines = await Machine.query().whereIn('backup_schedule', Object.keys(INTERVALS)).whereNotNull('backup_destination_id').with('workspace.owner', 'backupDestination').get();

    for (const machine of machines) {
        const last = (await machine.backups().where('trigger', 'scheduled').latest('id').first())?.created_at as Carbon | null | undefined;
        if (last !== null && last !== undefined && last.gt(now().subHours(INTERVALS[machine.backup_schedule]))) continue;

        const workspace = await machine.related<Workspace>('workspace');
        const owner = await workspace.related<User | null>('owner');
        if (owner === null || (await runner.unavailable(machine)) !== null) continue;

        try {
            const started = await runner.run(machine, owner, 'scheduled');
            cmd.line(`${machine.name}: ${started} service(s)`);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            cmd.warn(`${machine.name}: ${e.message}`);
        }
    }

    return Command.SUCCESS;
}
