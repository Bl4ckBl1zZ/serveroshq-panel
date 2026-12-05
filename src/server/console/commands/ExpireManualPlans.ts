/** app/Console/Commands/ExpireManualPlans.php: `plans:expire-manual`, hourly (routes/console.php). */
import { Command, type CommandContext } from '@/server/console/Command';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { Workspace } from '@/server/models/Workspace';

export const signature = 'plans:expire-manual';

export const description = 'End plans set by hand from /admin once their end date has passed';

export async function handle(cmd: CommandContext): Promise<number> {
    let ended = 0;

    // By id, not offset pages: each workspace drops out of the query once its plan ends.
    for (let after = 0; ; ) {
        const workspaces = await Workspace.query()
            .where('plan_source', 'manual')
            .whereNotNull('plan')
            .whereNotNull('manual_plan_until')
            .where('manual_plan_until', '<=', now())
            .where('id', '>', after)
            .orderBy('id')
            .limit(1000)
            .get();
        for (const workspace of workspaces) {
            const plan = workspace.plan == null ? '' : Plan.label(workspace.plan);

            await workspace
                .forceFill({
                    plan: null,
                    billing_interval: null,
                    plan_source: null,
                    manual_plan_until: null,
                    machine_limit_override: null,
                })
                .save();

            await Activity.system(workspace, 'plan.manual_ended', `the ${plan} plan`);
            cmd.line(`${workspace.name}: ${plan} ended`);
            ended++;
        }
        if (workspaces.length < 1000) break;
        after = workspaces[workspaces.length - 1].id;
    }

    cmd.info(`Ended ${ended} manual plan(s).`);

    return Command.SUCCESS;
}
