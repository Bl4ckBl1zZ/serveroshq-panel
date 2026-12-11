/**
 * App\Support\Fixes\FixActions (app/Support/Fixes/FixActions.php): the steps the server
 * agent may propose, and the daemon job each one becomes.
 */
import type { Machine } from '@/server/models/Machine';
import type { Workflow } from '@/server/models/Workflow';
import type { Workspace } from '@/server/models/Workspace';
import { asList, inventoryServices, isArr, mbStrlen, mbSubstr, toInt, toStr } from '@/server/support/Ai/php';
import { AgentAccess } from '@/server/support/Workflows/AgentAccess';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';

export interface FixStep {
    type: string;
    service: string;
    service_name: string;
    why: string;
    command?: string;
    workflow?: number;
}

export class FixActions {
    static readonly TYPES: Record<string, string> = {
        restart: 'Restart a managed service',
        start: 'Start a stopped managed service',
        stop: 'Stop a managed service',
        reload: 'Reload a managed service’s configuration',
        repair: 'Recreate a managed service from how ServerOS deployed it',
        command: 'Run a shell command inside a managed container',
        workflow: 'Run a workflow people allowed for agents',
    };

    static readonly MAX_STEPS = 4;

    static readonly MAX_COMMAND = 500;

    /** Async where PHP isn't: a workflow step loads the workspace's workflows. */
    static async clean(steps: unknown, machine: Machine): Promise<FixStep[]> {
        const services = new Map<string, Record<string, unknown>>();
        for (const s of inventoryServices(machine.inventory)) services.set(s.key as string, s);
        let workflows: Map<number, Workflow> | null = null;
        const out: FixStep[] = [];
        for (const raw of isArr(steps) ? asList(steps) : []) {
            if (!isArr(raw) || out.length >= FixActions.MAX_STEPS) continue;
            const step = raw as Record<string, unknown>;
            const type = toStr(step.type ?? '');
            if (type === 'workflow') {
                workflows ??= await FixActions.workflows(await machine.related<Workspace>('workspace'));
                const workflow = workflows.get(toInt(step.workflow ?? 0));
                if (workflow !== undefined) {
                    out.push({
                        type: 'workflow',
                        service: '',
                        service_name: workflow.name,
                        workflow: workflow.id,
                        why: mbSubstr(toStr(step.why ?? '').trim(), 0, 400),
                    });
                }

                continue;
            }
            const key = toStr(step.service ?? '');
            const service = services.get(key);
            const details = isArr(service?.details) ? (service!.details as Record<string, unknown>) : {};
            if (FixActions.TYPES[type] === undefined || service === undefined || details.managed !== 'true') continue;
            const clean: FixStep = {
                type,
                service: key,
                service_name: toStr(service.name ?? key),
                why: mbSubstr(toStr(step.why ?? '').trim(), 0, 400),
            };
            if (type === 'command') {
                const command = toStr(step.command ?? '').trim();
                if (!key.startsWith('docker:') || command === '' || mbStrlen(command) > FixActions.MAX_COMMAND) continue;
                clean.command = command;
            }
            out.push(clean);
        }

        return out;
    }

    /** The workflows the agent may propose: ones people opened to agents, ready to run. */
    static async workflows(workspace: Workspace): Promise<Map<number, Workflow>> {
        const found = await workspace.workflows().where('internal', false).where('agent_access', '!=', AgentAccess.OFF).orderBy('name').limit(30).get();
        const out = new Map<number, Workflow>();
        for (const workflow of found) {
            if (AgentAccess.of(workflow) === AgentAccess.OFF) continue;
            if (Object.keys(await WorkflowSteps.problems(WorkflowSteps.clean(workflow.graph), workspace)).length > 0) continue;
            out.set(workflow.id, workflow);
        }

        return out;
    }

    static job(step: Record<string, unknown>): [string, Record<string, unknown>] {
        switch (step.type) {
            case 'command':
                return ['service_exec', { type: 'service_exec', service: step.service, command: step.command, timeout_secs: 300 }];
            case 'repair':
                return ['service_repair', { type: 'service_repair', service: step.service }];
            default:
                return ['service_action', { type: 'service_action', service: step.service, action: step.type }];
        }
    }
}
