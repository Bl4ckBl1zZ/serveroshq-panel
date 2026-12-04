/** app/Console/Commands/CheckDueUpdates.php: `updates:check-due`, at 23 past each hour (routes/console.php). */
import { sql } from 'kysely';
import { Command, type CommandContext } from '@/server/console/Command';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import { PackageUpdates } from '@/server/support/Machines/PackageUpdates';

export const signature = 'updates:check-due {--limit=200 : The most machines to check in one run}';

export const description = 'Ask online machines what OS updates are waiting, once a day each';

export const DUE_AFTER_HOURS = 20;

export const RETRY_AFTER_HOURS = 6;

export async function handle(cmd: CommandContext): Promise<number> {
    const limit = Math.max(1, Number.parseInt(String(cmd.option('limit') ?? '200'), 10) || 0);
    const due = await Machine.query()
        .whereNotNull('uid')
        .whereNull('disconnected_at')
        .where('last_seen_at', '>=', now().subSeconds(60))
        .where((q) => q.whereNull('updates_checked_at').orWhere('updates_checked_at', '<', now().subHours(DUE_AFTER_HOURS)))
        .orderByRaw(sql`case when updates_checked_at is null then 0 else 1 end`)
        .orderBy('updates_checked_at')
        .orderBy('id')
        .limit(limit * 2)
        .get();

    const busy = new Set(
        (
            await DaemonJob.query()
                .whereIn('machine_id', due.map((m) => m.id))
                .whereIn('kind', PackageUpdates.KINDS)
                .where((q) =>
                    q
                        .where('created_at', '>=', now().subHours(RETRY_AFTER_HOURS))
                        .orWhere((q2) => q2.whereIn('state', ['queued', 'running']).where('updated_at', '>=', now().subMinutes(DaemonJob.STALE_AFTER_MINUTES))),
                )
                .pluck<number>('machine_id')
        ).map(Number),
    );

    let queued = 0;
    for (const machine of due) {
        if (queued >= limit) {
            break;
        }
        if (busy.has(machine.id)) {
            continue;
        }
        if ((await PackageUpdates.check(machine)) !== null) {
            queued++;
        }
    }

    if (queued > 0) {
        cmd.info(`Asked ${queued} machine(s) for their updates.`);
    }

    return Command.SUCCESS;
}
