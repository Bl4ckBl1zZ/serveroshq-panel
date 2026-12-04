/** app/Console/Commands/RelevelLogs.php: `logs:relevel`. */
import { Command, type CommandContext } from '@/server/console/Command';
import { connectionTransaction } from '@/server/db/connections';
import { LogEntry } from '@/server/models/LogEntry';
import { LogCounts, type CountedRow } from '@/server/support/Logs/LogCounts';
import { LogLevel } from '@/server/support/Logs/LogLevel';
import { LogStore } from '@/server/support/Logs/LogStore';

export const signature = 'logs:relevel';

export const description = 'Read the level again on journald lines stored as info, now that priority 6 no longer outranks the line';

export async function handle(cmd: CommandContext): Promise<number> {
    let moved = 0;
    const ours = LogStore.ours();
    let after = 0;

    for (;;) {
        const lines = await LogEntry.query()
            .onConnection(ours)
            .where('stream', 'journal')
            .where('level', 'info')
            .where('id', '>', after)
            .select('id', 'machine_id', 'service', 'logged_at', 'level', 'message')
            .orderBy('id')
            .limit(2000)
            .get();
        if (lines.length === 0) break;
        after = lines[lines.length - 1].id;

        const changed = lines.map((line) => [line, LogLevel.detect(line.message)] as const).filter(([, level]) => level !== 'info');
        if (changed.length > 0) {
            await connectionTransaction(ours, async () => {
                const byLevel = new Map<string, number[]>();
                for (const [line, level] of changed) byLevel.set(level, [...(byLevel.get(level) ?? []), line.id]);
                for (const [level, ids] of byLevel) await LogEntry.query().onConnection(ours).whereIn('id', ids).update({ level });
                const row = (line: LogEntry, level: string): CountedRow => ({ machine_id: line.machine_id, service: line.service, logged_at: line.logged_at, level });
                await LogCounts.subtract(changed.map(([line]) => row(line, 'info')), ours);
                await LogCounts.add(changed.map(([line, level]) => row(line, level)), ours);
            });
            moved += changed.length;
        }
        if (lines.length < 2000) break;
    }

    cmd.info(`Moved ${moved} lines to the level they show.`);

    return Command.SUCCESS;
}
