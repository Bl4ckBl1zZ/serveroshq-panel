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

    await Workspace.query()
        .where('plan_source', 'manual')
        .whereNotNull('plan')
        .whereNotNull('manual_plan_until')
        .where('manual_plan_until', '<=', now())
        .each(async (workspace: Workspace) => {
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
        });

    cmd.info(`Ended ${ended} manual plan(s).`);

    return Command.SUCCESS;
}
