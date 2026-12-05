/**
 * app/Console/Commands/CloseStaleViewAs.php: `view-as:close-stale`, every five minutes
 * (routes/console.php). Ends View as sessions idle for longer than a sign-in lasts,
 * as of when they were last used.
 */
import { Command, type CommandContext } from '@/server/console/Command';
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { ImpersonationSession } from '@/server/models/ImpersonationSession';

export const signature = 'view-as:close-stale';

export const description = 'End "View as" sessions that went quiet for longer than a sign-in lasts, as of when they were last used';

export async function handle(cmd: CommandContext): Promise<number> {
    let closed = 0;
    const before = now().subMinutes(Math.trunc(Number(config('session.lifetime'))));
    // By id, not offset pages: each session drops out of the query once it's closed.
    for (let after = 0; ; ) {
        const sessions = await ImpersonationSession.query()
            .whereNull('ended_at')
            .where('last_seen_at', '<', before)
            .where('id', '>', after)
            .orderBy('id')
            .limit(1000)
            .with('admin', 'user')
            .get();
        for (const session of sessions) {
            await session.finish('expired');
            closed++;
        }
        if (sessions.length < 1000) break;
        after = sessions[sessions.length - 1].id;
    }

    cmd.info(`Closed ${closed} View as ${closed === 1 ? 'session' : 'sessions'}.`);

    return Command.SUCCESS;
}
