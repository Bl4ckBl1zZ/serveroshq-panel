/** app/Console/Commands/BackfillLogCounts.php: `logs:backfill-counts`. */
import { sql } from 'kysely';
import { Command, type CommandContext } from '@/server/console/Command';
import { connectionDb } from '@/server/db/connections';
import { now } from '@/server/laravel/clock';
import { LogCounts } from '@/server/support/Logs/LogCounts';
import { LogStore } from '@/server/support/Logs/LogStore';

export const signature = 'logs:backfill-counts';

export const description = 'Count the stored log lines per minute for the Logs chart';

export async function handle(cmd: CommandContext): Promise<number> {
    const hour = 3_600_000;
    const ours = LogStore.ours();
    const row = (await connectionDb(ours).selectFrom('log_entries').select(sql`min(logged_at)`.as('oldest')).executeTakeFirst()) as { oldest: unknown } | undefined;
    const oldest = row?.oldest ?? null;
    if (oldest === null) {
        cmd.info('No lines to count.');

        return Command.SUCCESS;
    }

    let until = now().subMinutes(2).getTimestampMs();
    until -= until % LogCounts.MINUTE;
    const first = Math.trunc(Number(oldest));
    const from = first - (first % LogCounts.MINUTE);

    const bar = cmd.output.createProgressBar(Math.ceil(Math.max(0, until - from) / hour));
    for (let at = from; at < until; at += hour) {
        await LogCounts.recount(at, Math.min(at + hour, until), ours);
        bar.advance();
    }
    bar.finish();
    cmd.newLine();
    cmd.info('Done.');

    return Command.SUCCESS;
}
