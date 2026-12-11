/**
 * App\Mcp\Tools\Workflow\WorkflowView: a workflow and its runs as the workflow tools return
 * them. People who can't manage machines see http steps without their secrets and command
 * steps without their output, as in the editor.
 */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { blank } from '@/server/laravel/validation/support';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import type { WorkflowRun } from '@/server/models/WorkflowRun';
import { AgentAccess } from '@/server/support/Workflows/AgentAccess';
import { AgentRuns } from '@/server/support/Workflows/AgentRuns';
import { WorkflowSteps, type Graph, type GraphNode } from '@/server/support/Workflows/WorkflowSteps';
import { WorkflowText } from '@/server/support/Workflows/WorkflowText';
import type { McpContext } from '../../McpContext';
import { WorkflowReference } from './WorkflowReference';
import { WorkflowWords } from './WorkflowWords';
import { Workflows } from './Workflows';

type Row = Record<string, unknown>;

const filled = (value: unknown) => !blank(value);

/** PHP (object) (array) $value: always a JSON object. */
function object(value: unknown): Row {
    if (value === null || value === undefined) return {};
    if (Array.isArray(value)) return Object.fromEntries(value.map((v, i) => [String(i), v]));
    if (typeof value === 'object') return { ...(value as Row) };
    return { scalar: value };
}

const withoutNulls = (row: Row): Row => Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null && v !== undefined));

/** The ids a run reaches from the trigger, in the order it reaches them. */
function reached(graph: Graph): Set<string> {
    const order = new Set<string>();
    const queue = graph.nodes.filter((n) => n.kind === 'trigger').map((n) => n.id);
    let id: string | undefined;
    while ((id = queue.shift()) !== undefined) {
        if (order.has(id)) continue;
        order.add(id);
        for (const edge of graph.edges) {
            if (edge.source === id && !order.has(edge.target)) queue.push(edge.target);
        }
    }

    return order;
}

const time = (timestamp: unknown): string => Carbon.createFromTimestamp(Math.trunc(Number(timestamp) || 0)).toIso8601String();

export const WorkflowView = {
    phpClass: 'App\\Mcp\\Tools\\Workflow\\WorkflowView',

    row(workflow: Workflow, recent: WorkflowRun[], words: WorkflowWords, context: McpContext): Row {
        const last = recent.length === 0 ? null : recent.reduce((a, b) => (b.id > a.id ? b : a));
        const nodes = (workflow.graph as { nodes?: unknown } | null)?.nodes;

        return {
            id: workflow.id,
            name: workflow.name,
            description: workflow.description,
            enabled: workflow.enabled,
            agentAccess: AgentAccess.of(workflow),
            trigger: workflow.trigger,
            triggerWords: words.trigger(workflow.triggerRules()),
            steps: Math.max(0, (nodes !== null && typeof nodes === 'object' ? Object.keys(nodes).length : 0) - 1),
            lastRun: last ? { id: last.id, state: last.state, at: last.started_at.toIso8601String() } : null,
            lastRunAt: workflow.last_run_at?.toIso8601String() ?? null,
            runs7d: recent.length,
            failed7d: recent.filter((r) => r.state === 'failed').length,
            nextRunAt: workflow.enabled ? (workflow.next_run_at?.toIso8601String() ?? null) : null,
            url: context.url(`/workflows/${workflow.id}`),
        };
    },

    async full(workflow: Workflow, context: McpContext, words: WorkflowWords | null = null, runs = 10): Promise<Row> {
        words ??= await WorkflowWords.for(context.workspace);
        const graph = WorkflowSteps.clean(workflow.graph);
        const found = await WorkflowSteps.problems(graph, context.workspace);
        const problems = Workflows.problems(found, graph);
        const plan = context.workspace.hasAutomations();
        const rules = workflow.triggerRules();
        const shown = (await context.can(WorkspacePermission.ManageMachines)) ? graph : WorkflowSteps.withoutSecrets(graph);
        const runAs = await workflow.related<User | null>('runAs');
        const recent =
            runs > 0
                ? ((await workflow.runs().with('user').latest('id').limit(runs).get()) as WorkflowRun[])
                : [];

        return {
            id: workflow.id,
            name: workflow.name,
            description: workflow.description,
            enabled: workflow.enabled,
            agentAccess: AgentAccess.of(workflow),
            trigger: {
                event: workflow.trigger,
                label: WorkflowReference.label(workflow.trigger),
                words: words.trigger(rules),
            },
            webhook:
                workflow.trigger === 'webhook'
                    ? {
                          hasUrl: workflow.webhook_token !== null,
                          note:
                              workflow.webhook_token !== null
                                  ? 'The webhook URL is a secret, so it isn’t shown here: the person can copy it from the trigger step on the workflow’s dashboard page (url), with a GitHub Actions snippet. POST JSON to it to start a run; its fields are {{data.<field>}}. It only starts runs while the workflow is on.'
                                  : 'Saving the workflow (update_workflow) makes its webhook URL, shown on its dashboard page.',
                      }
                    : null,
            runAs: runAs?.name ?? null,
            nextRunAt: workflow.enabled ? (workflow.next_run_at?.toIso8601String() ?? null) : null,
            lastRunAt: workflow.last_run_at?.toIso8601String() ?? null,
            updatedAt: workflow.updated_at?.toIso8601String() ?? null,
            graph: WorkflowView.graph(shown),
            steps: WorkflowView.steps(shown, words, found),
            problems,
            hints: WorkflowView.hints(shown, words),
            canTurnOn: plan && problems.length === 0,
            planAllows: plan,
            recentRuns: await Promise.all(recent.map((r) => WorkflowView.run(r, context, false))),
            url: context.url(`/workflows/${workflow.id}`),
        };
    },

    graph(graph: Graph): { nodes: Row[]; edges: Row[] } {
        return {
            nodes: graph.nodes.map((n) => ({
                id: n.id,
                kind: n.kind,
                title: n.title,
                description: n.description,
                rules: object(n.rules),
                x: n.x,
                y: n.y,
            })),
            edges: graph.edges.map((e) => ({
                id: e.id,
                source: e.source,
                port: e.port,
                target: e.target,
            })),
        };
    },

    steps(graph: Graph, words: WorkflowWords, problems: Record<string, string> = {}): Row[] {
        const nodes = new Map<string, GraphNode>();
        for (const n of graph.nodes) nodes.set(n.id, n);
        const order = reached(graph);

        const steps: Row[] = [];
        for (const id of [...order, ...[...nodes.keys()].filter((k) => !order.has(k))]) {
            const node = nodes.get(id)!;
            const next: Record<string, string[]> = {};
            for (const port of WorkflowSteps.PORTS[node.kind]) {
                next[port] = graph.edges.filter((e) => e.source === id && e.port === port).map((e) => e.target);
            }
            steps.push(
                withoutNulls({
                    id,
                    kind: node.kind,
                    label: WorkflowText.kindLabel(node.kind),
                    title: node.title,
                    does: words.step(node),
                    next,
                    problem: problems[id] ?? null,
                    connected: order.has(id) ? null : false,
                }),
            );
        }

        return steps;
    },

    hints(graph: Graph, words: WorkflowWords): { step: string; hint: string }[] {
        const hints: { step: string; hint: string }[] = [];
        const add = (id: string, hint: string) => hints.push({ step: id, hint });
        const order = reached(graph);

        for (const node of graph.nodes) {
            const id = node.id;
            const kind = node.kind;
            const rules = object(node.rules);

            if (!order.has(id)) {
                add(id, 'Nothing leads to this step, so it never runs.');
            }
            const names = WorkflowReference.ruleNames(kind, rules);
            const unused = Object.keys(rules).filter((k) => !names.includes(k));
            if (unused.length > 0) {
                add(id, 'Not used by ' + (kind === 'trigger' ? 'this trigger' : kind === 'branch' ? 'this check' : `a ${kind} step`) + ', so ignored: ' + unused.join(', ') + '.');
            }

            const machineRef = rules.machine_id ?? null;
            const machine = words.machine(machineRef);
            const service = rules.service ?? null;

            if (kind === 'trigger') {
                if (filled(machineRef) && machine === null) {
                    add(id, `No machine #${String(machineRef)} in this workspace, so this trigger never fires. Use an id from choices.machines, or leave machine_id out for any.`);
                }
                if ((rules.event ?? null) === 'schedule' && rules.at !== undefined && rules.at !== null && !/^\d{1,2}:\d{2}$/.test(String(rules.at))) {
                    add(id, '“at” should be HH:MM (UTC); 03:00 is used instead.');
                }

                continue;
            }

            const onMachine =
                WorkflowReference.MACHINE_STEPS.includes(kind) || (kind === 'branch' && ['service_running', 'disk_below'].includes(String(rules.condition ?? '')));
            if (!onMachine || machine === null || !filled(service) || service === WorkflowSteps.FROM_TRIGGER || kind === 'backup') {
                continue;
            }
            const key = String(service);
            if (kind === 'redeploy') {
                if (!machine.deploys.includes(key)) {
                    add(
                        id,
                        `Nothing called “${key}” has been deployed to ${machine.name}, so there’s no deploy to repeat. Deployed there: ` +
                            (machine.deploys.length === 0 ? 'nothing yet' : machine.deploys.join(', ')) +
                            '.',
                    );
                }

                continue;
            }
            if (kind === 'branch' && (rules.condition ?? null) === 'disk_below') {
                continue;
            }
            const found = machine.services.find((s) => s.key === service) ?? null;
            if (found === null) {
                add(id, `No service with the key “${key}” in ${machine.name}’s latest scan. Use a key from choices.machines[].services.`);
            } else if (kind !== 'branch' && !found.managed) {
                add(id, `${found.name} isn’t managed by ServerOS yet, so this step would fail; adopt it first.`);
            } else if (kind === 'command' && !found.container) {
                add(id, `Commands run inside containers; ${found.name} isn’t one.`);
            }
        }

        return hints;
    },

    async run(run: WorkflowRun, context: McpContext, full = true, logLines = 100): Promise<Row> {
        const shown = run.shown(await context.can(WorkspacePermission.ManageMachines));
        const steps = shown.steps;
        const failed = Object.values(steps).find((s) => (s.unhandled ?? false) === true) ?? null;
        const trigger = (run.trigger ?? {}) as Row;
        const out: Row = {
            id: run.id,
            workflowId: run.workflow_id,
            state: run.state,
            finished: run.finished(),
            trigger: { kind: trigger.kind ?? 'manual', summary: trigger.summary ?? '' } as Row,
            user: await run.startedByName(),
            startedAt: run.started_at.toIso8601String(),
            finishedAt: run.finished_at?.toIso8601String() ?? null,
            seconds: Math.trunc(run.started_at.diffInSeconds(run.finished_at ?? now())),
            failedBecause: failed?.message ?? null,
            agent: AgentRuns.props(run),
            url: context.url(`/workflows/${run.workflow_id}?run=${run.id}`),
        };
        if (!full) {
            return out;
        }

        const nodes = new Map<string, Row>();
        const graphNodes = (run.graph as { nodes?: unknown } | null)?.nodes;
        if (graphNodes !== null && typeof graphNodes === 'object') {
            for (const n of Object.values(graphNodes as Record<string, Row>)) nodes.set(String(n.id), n);
        }
        const logs = shown.logs;
        (out.trigger as Row).data = object(trigger.data ?? []);
        out.steps = Object.entries(steps).map(([id, step]) => {
            const node = nodes.get(id);
            const jobs = step.jobs ?? [];
            const emptyJobs = Array.isArray(jobs) ? jobs.length === 0 : jobs !== null && typeof jobs === 'object' && Object.keys(jobs).length === 0;
            return withoutNulls({
                id,
                kind: node?.kind ?? null,
                title: (node?.title ?? '') !== '' ? node!.title : WorkflowText.kindLabel(String(node?.kind ?? '')),
                state: step.state ?? 'pending',
                message: step.message ?? null,
                leftBy: step.port ?? null,
                unhandled: step.unhandled ? true : null,
                jobs: emptyJobs ? null : Object.values(jobs as Row),
                until: step.until !== undefined && step.until !== null && (step.state ?? null) === 'waiting' ? time(step.until) : null,
                startedAt: step.startedAt !== undefined && step.startedAt !== null ? time(step.startedAt) : null,
                finishedAt: step.finishedAt !== undefined && step.finishedAt !== null ? time(step.finishedAt) : null,
            });
        });
        out.notReached = [...nodes.keys()].filter((k) => !(k in steps));
        out.logs = (logLines > 0 ? logs.slice(-logLines) : []).map((l) => ({
            at: Carbon.createFromTimestampMs(l.t).toIso8601String(),
            step: l.node,
            level: l.level,
            message: l.message,
        }));
        out.logLines = logs.length;

        return out;
    },
};
