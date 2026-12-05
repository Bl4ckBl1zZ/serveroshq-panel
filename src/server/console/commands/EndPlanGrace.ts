/** app/Console/Commands/EndPlanGrace.php: `plans:end-grace`, hourly (routes/console.php). */
import { Command, type CommandContext } from '@/server/console/Command';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { Workspace } from '@/server/models/Workspace';

export const signature = 'plans:end-grace';

export const description = 'End plans whose renewal payment still hasn’t gone through once their grace period is over';

export async function handle(cmd: CommandContext): Promise<number> {
    let ended = 0;

    // By id, not offset pages: each workspace drops out of the query once its plan ends.
    for (let after = 0; ; ) {
        const workspaces = await Workspace.query()
            .whereNotNull('plan')
            .whereNotNull('plan_grace_until')
            .where('plan_grace_until', '<=', now())
            .where((q) => q.whereNull('plan_source').orWhere('plan_source', '!=', 'manual'))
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
                    plan_grace_until: null,
                })
                .save();

            await Activity.system(workspace, 'plan.ended', `the ${plan} plan`, null, { reason: 'unpaid' });
            cmd.line(`${workspace.name}: ${plan} ended`);
            ended++;
        }
        if (workspaces.length < 1000) break;
        after = workspaces[workspaces.length - 1].id;
    }

    cmd.info(`Ended ${ended} unpaid plan(s).`);

    return Command.SUCCESS;
}
