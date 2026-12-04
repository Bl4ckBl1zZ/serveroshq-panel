/**
 * App\Support\Admin\ManualPlan (app/Support/Admin/ManualPlan.php): staff put a workspace on a
 * plan by hand (or take it off), noted in the admin log and the workspace's activity.
 *
 *   await ManualPlan.set(admin, workspace, Plan.Pro, BillingInterval.Annual, until, null, 'Startup deal');
 */
import type { BillingInterval } from '@/server/enums/BillingInterval';
import { Plan } from '@/server/enums/Plan';
import type { Carbon } from '@/server/laravel/carbon';
import { Activity } from '@/server/models/Activity';
import { AdminAction } from '@/server/models/AdminAction';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

function snapshot(workspace: Workspace): Record<string, unknown> {
    return {
        plan: workspace.plan ? Plan.label(workspace.plan) : null,
        interval: workspace.billing_interval ?? null,
        until: workspace.manual_plan_until?.toDateString() ?? null,
        machines: workspace.machine_limit_override ?? null,
    };
}

export const ManualPlan = {
    async set(
        admin: User,
        workspace: Workspace,
        plan: Plan | null,
        interval: BillingInterval | null,
        until: Carbon | null,
        machineLimit: number | null,
        note: string,
    ): Promise<void> {
        const before = snapshot(workspace);

        await workspace
            .forceFill(
                plan === null
                    ? { plan: null, billing_interval: null, plan_source: null, manual_plan_until: null, machine_limit_override: null, plan_note: note }
                    : {
                          plan,
                          billing_interval: interval,
                          plan_source: 'manual',
                          manual_plan_until: until?.copy().endOfDay() ?? null,
                          trial_ends_at: null,
                          machine_limit_override: machineLimit,
                          plan_note: note,
                      },
            )
            .save();

        await AdminAction.record(admin, 'workspace.plan_set', workspace, { before, after: snapshot(workspace), note });
        const meta: Record<string, unknown> = {};
        const theInterval = plan ? (workspace.billing_interval ?? null) : null;
        if (theInterval) meta.interval = theInterval;
        const theUntil = workspace.manual_plan_until?.format('j M Y') ?? null;
        if (theUntil) meta.until = theUntil;
        await Activity.system(workspace, 'plan.set_by_serveros', plan ? Plan.label(plan) : null, null, meta);
    },
};
