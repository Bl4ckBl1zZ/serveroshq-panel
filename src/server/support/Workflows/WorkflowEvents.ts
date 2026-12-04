/**
 * App\Support\Workflows\WorkflowEvents (app/Support/Workflows/WorkflowEvents.php): starts the
 * enabled workflows whose trigger matches something that happened (a deploy finished, a
 * service went down, a monitor...). Nothing starts for a machine in planned work, a muted
 * monitor, or a workflow that ran in the last two minutes.
 */
import { now } from '@/server/laravel/clock';
import { Log, report } from '@/server/log';
import { Machine } from '@/server/models/Machine';
import { Monitor } from '@/server/models/Monitor';
import { Workflow } from '@/server/models/Workflow';
import { toInt } from '@/server/support/Ai/php';
import { WorkflowEngine } from './WorkflowEngine';

export class WorkflowEvents {
    static readonly KEY = 'App\\Support\\Workflows\\WorkflowEvents';

    constructor(private readonly engine: WorkflowEngine = WorkflowEngine.make()) {}

    async dispatch(workspaceId: number, event: string, summary: string, data: Record<string, unknown> = {}): Promise<number> {
        let started = 0;

        if (data.machine_id !== undefined && data.machine_id !== null && (await Machine.query().whereKey(data.machine_id as number).first())?.inMaintenance()) {
            return 0;
        }
        if (data.monitor_id !== undefined && data.monitor_id !== null) {
            const monitor = await Monitor.query().whereKey(data.monitor_id as number).first();
            if (monitor !== null && (await monitor.muted())) return 0;
        }

        try {
            const workflows = await Workflow.query().with('workspace').where('workspace_id', workspaceId).where('enabled', true).where('trigger', event).get();

            for (const workflow of workflows) {
                if (!WorkflowEvents.matches(workflow.triggerRules(), data)) continue;
                if (workflow.last_run_at?.gt(now().subSeconds(Workflow.COOLDOWN_SECONDS))) {
                    Log.info('Workflow run skipped: cooldown', { workflow: workflow.id, event });
                    continue;
                }
                if ((await this.engine.start(workflow, event, summary, data)) !== null) {
                    started++;
                }
            }
        } catch (e) {
            report(e);
        }

        return started;
    }

    private static matches(rules: Record<string, unknown>, data: Record<string, unknown>): boolean {
        const filled = (key: string) => rules[key] !== undefined && rules[key] !== null && rules[key] !== '';

        if (filled('machine_id') && toInt(rules.machine_id) !== toInt(data.machine_id ?? 0)) return false;
        if (filled('monitor_id') && toInt(rules.monitor_id) !== toInt(data.monitor_id ?? 0)) return false;
        if (filled('service') && ![data.service ?? null, data.service_key ?? null].includes(rules.service as string)) return false;
        if (filled('outcome') && rules.outcome !== 'any' && rules.outcome !== (data.outcome ?? null)) return false;

        return true;
    }
}
