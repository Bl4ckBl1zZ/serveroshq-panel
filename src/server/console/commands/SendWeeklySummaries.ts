/** app/Console/Commands/SendWeeklySummaries.php: `summaries:send`, Mondays at 07:41. */
import { Command, type CommandContext } from '@/server/console/Command';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { report } from '@/server/log';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { WeeklySummaryMail } from '@/server/notifications/WeeklySummaryMail';
import type { Builder } from '@/server/orm/Builder';
import { WeeklySummary } from '@/server/support/Health/WeeklySummary';

export const signature = 'summaries:send';

export const description = 'Email each workspace’s week to the people who want it';

export async function handle(cmd: CommandContext): Promise<number> {
    const summaries = app.make<WeeklySummary>('App\\Support\\Health\\WeeklySummary', () => new WeeklySummary());
    let sent = 0;
    let after = 0;

    for (;;) {
        const workspaces = await Workspace.query()
            .where((q: Builder<Workspace>) => q.whereNull('summary_sent_at').orWhere('summary_sent_at', '<', now().subDays(6)))
            .where('id', '>', after)
            .orderBy('id')
            .limit(50)
            .get();
        if (workspaces.length === 0) break;
        after = workspaces[workspaces.length - 1].id;

        for (const workspace of workspaces) {
            await workspace.forceFill({ summary_sent_at: now() }).saveQuietly();
            try {
                const summary = await summaries.build(workspace);
                if (summary === null) continue;
                const recipients = (await workspace.members().wherePivot('weekly_summary', true).get()) as User[];
                if (recipients.length > 0) {
                    await Notification.send(recipients, new WeeklySummaryMail(workspace.name, summary, workspace.url(), workspace.id));
                    sent += recipients.length;
                }
            } catch (e) {
                report(e);
            }
        }
        if (workspaces.length < 50) break;
    }

    cmd.info(`Sent ${sent} ${sent === 1 ? 'summary' : 'summaries'}.`);

    return Command.SUCCESS;
}
