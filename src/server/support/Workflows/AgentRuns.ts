/**
 * App\Support\Workflows\AgentRuns (app/Support/Workflows/AgentRuns.php).
 *
 * Runs an AI agent started: who it was, why, and the person who approved it.
 * An agent never acts on a machine directly; it asks for a workflow a person
 * allowed (AgentAccess), and an "ask" workflow's run waits here for approval.
 *
 * A run's agent: {kind: mcp|api|assistant|fixes, name, reason, token?, fix?,
 * approval: {state: pending|approved|declined|expired, by?, byName?, at?, why?}}
 */
import { transaction } from '@/server/db';
import type { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import type { McpContext } from '@/server/mcp/McpContext';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import { isArr, mbSubstr } from '@/server/support/Ai/php';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { AgentAccess } from './AgentAccess';
import { WorkflowEngine } from './WorkflowEngine';
import { WorkflowText } from './WorkflowText';

export type AgentRecord = Record<string, unknown>;
export type PlannedStep = { id: string; kind: string; title: string; destructive: boolean };

/** AgentTasks::TRIGGER, spelled out here so this file doesn't load the agent tasks. */
const AGENT_TASK_TRIGGER = 'agent_task';

function filtered(values: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null && v !== undefined));
}

function approvalOf(agent: AgentRecord | null | undefined): Record<string, unknown> | null {
    const approval = agent?.approval;
    return isArr(approval) && !Array.isArray(approval) ? (approval as Record<string, unknown>) : null;
}

export class AgentRuns {
    static readonly phpClass = 'App\\Support\\Workflows\\AgentRuns';
    static readonly KEY = 'App\\Support\\Workflows\\AgentRuns';
    static readonly APPROVAL_HOURS = 24;
    static readonly STATE = 'approval';

    constructor(private readonly engine: WorkflowEngine = WorkflowEngine.make()) {}

    /** app(AgentRuns::class). */
    static make(): AgentRuns {
        return app.make<AgentRuns>(AgentRuns.KEY, () => new AgentRuns());
    }

    static async fromMcp(context: McpContext, reason: string | null, ask: boolean): Promise<AgentRecord> {
        return filtered({
            kind: context.via === 'assistant' ? 'assistant' : context.via === 'api' ? 'api' : 'mcp',
            name: await context.client(),
            token: context.token?.id ?? null,
            reason: AgentRuns.reason(reason),
            approval: ask ? { state: 'pending' } : null,
        });
    }

    /** The agent behind a run, counting a coding-agent task's own runs. */
    static of(run: WorkflowRun): AgentRecord | null {
        const agent = run.agent as unknown;
        if (isArr(agent) && !Array.isArray(agent)) {
            return agent as AgentRecord;
        }
        const trigger = (isArr(run.trigger) ? run.trigger : {}) as Record<string, unknown>;
        if (trigger.kind === AGENT_TASK_TRIGGER) {
            const data = (isArr(trigger.data) ? trigger.data : {}) as Record<string, unknown>;
            return { kind: 'task', name: 'Coding agent', task: data.task ?? null };
        }

        return null;
    }

    /** What the activity log keeps of an agent: which one, and who approved it. */
    static meta(agent: AgentRecord | null): Record<string, unknown> {
        if (agent === null) {
            return {};
        }
        const approval = approvalOf(agent);

        return filtered({
            agent: agent.kind ?? null,
            agent_name: agent.name ?? null,
            token: agent.token ?? null,
            fix: agent.fix ?? null,
            task: agent.task ?? null,
            approved_by: approval?.state === 'approved' ? (approval.byName ?? null) : null,
        });
    }

    static reason(reason: string | null | undefined): string | null {
        const trimmed = String(reason ?? '').trim();

        return trimmed === '' ? null : mbSubstr(trimmed, 0, 500);
    }

    static expiresAt(run: WorkflowRun): Carbon | null {
        return run.state === AgentRuns.STATE ? run.started_at.addHours(AgentRuns.APPROVAL_HOURS) : null;
    }

    /** What a page shows of a run's agent. */
    static props(run: WorkflowRun): Record<string, unknown> | null {
        const agent = AgentRuns.of(run);
        if (agent === null) {
            return null;
        }
        const approval = approvalOf(agent);

        return {
            kind: String(agent.kind ?? 'mcp'),
            name: String(agent.name ?? 'An agent'),
            reason: agent.reason ?? null,
            approval:
                approval === null
                    ? null
                    : {
                          state: String(approval.state ?? 'pending'),
                          by: approval.byName ?? null,
                          at: approval.at ?? null,
                          why: approval.why ?? null,
                      },
            expiresAt: AgentRuns.expiresAt(run)?.toIso8601String() ?? null,
            steps: AgentRuns.plannedSteps(run),
        };
    }

    /** The steps a run may take, in order from its trigger, as a person reads them. */
    static plannedSteps(run: WorkflowRun): PlannedStep[] {
        return AgentRuns.stepsOf(run.graph);
    }

    /** A graph's steps, in order from its trigger, as a person reads them. */
    static stepsOf(value: unknown): PlannedStep[] {
        const graph = (isArr(value) ? value : {}) as Record<string, unknown>;
        const rawNodes = graph.nodes;
        const nodeList = (Array.isArray(rawNodes) ? rawNodes : isArr(rawNodes) ? Object.values(rawNodes as object) : []) as Record<string, unknown>[];
        const edges = (Array.isArray(graph.edges) ? graph.edges : isArr(graph.edges) ? Object.values(graph.edges as object) : []) as Record<string, unknown>[];
        const nodes = new Map<string, Record<string, unknown>>();
        for (const node of nodeList) {
            if (isArr(node)) nodes.set(String(node.id ?? ''), node);
        }
        const trigger = nodeList.find((node) => isArr(node) && node.kind === 'trigger');

        const seen = new Set<string>();
        const queue: string[] = trigger === undefined ? [] : [String(trigger.id)];
        while (queue.length > 0) {
            const id = queue.shift() as string;
            if (seen.has(id)) continue;
            seen.add(id);
            for (const edge of edges) {
                if (isArr(edge) && String(edge.source) === id) queue.push(String(edge.target));
            }
        }

        const out: PlannedStep[] = [];
        for (const id of seen) {
            const node = nodes.get(id);
            if (node === undefined || node.kind === 'trigger') continue;
            const kind = String(node.kind);
            const title = typeof node.title === 'string' && node.title !== '' ? node.title : WorkflowText.kindLabel(kind);
            out.push({ id, kind, title, destructive: AgentAccess.destructive(kind) });
        }

        return out;
    }

    async approve(run: WorkflowRun, user: User): Promise<void> {
        await transaction(async () => {
            await this.lockWaiting(run);
            const agent: AgentRecord = { ...(AgentRuns.recordOf(run) ?? {}) };
            agent.approval = { state: 'approved', by: user.id, byName: user.name, at: now().toIso8601String() };
            run.forceFill({ state: 'running', agent, started_at: now() });
            this.engine.log(run, null, 'info', `Approved by ${user.name}.`);
            await run.save();
            const workflow = await run.related<Workflow>('workflow');
            await Activity.record(workflow.workspace_id, 'workflow.approve', workflow.name, null, user, { run: run.id, ...AgentRuns.meta(agent) });
        });

        await this.engine.advance(run);
    }

    async decline(run: WorkflowRun, user: User, why: string | null): Promise<void> {
        await transaction(async () => {
            await this.lockWaiting(run);
            const reason = AgentRuns.reason(why);
            const agent: AgentRecord = { ...(AgentRuns.recordOf(run) ?? {}) };
            agent.approval = filtered({ state: 'declined', by: user.id, byName: user.name, at: now().toIso8601String(), why: reason });
            run.forceFill({ state: 'cancelled', agent, finished_at: now() });
            this.engine.log(run, null, 'warning', `Declined by ${user.name}` + (reason !== null ? `: ${reason}` : '.'));
            await run.save();
            const workflow = await run.related<Workflow>('workflow');
            await Activity.record(workflow.workspace_id, 'workflow.decline', workflow.name, null, user, filtered({ run: run.id, why: reason, ...AgentRuns.meta(agent) }));
        });
    }

    /** Ends requests nobody answered in time. */
    async expire(): Promise<number> {
        let expired = 0;
        const runs = await WorkflowRun.query().where('state', AgentRuns.STATE).where('started_at', '<', now().subHours(AgentRuns.APPROVAL_HOURS)).limit(200).get();
        for (const run of runs) {
            const done = await transaction(async () => {
                const locked = await WorkflowRun.query().lockForUpdate().find(run.id);
                if (locked === null || locked.state !== AgentRuns.STATE) {
                    return false;
                }
                run.setRawAttributes(locked.getAttributes(), true);
                const agent: AgentRecord = { ...(AgentRuns.recordOf(run) ?? {}) };
                agent.approval = { state: 'expired', at: now().toIso8601String() };
                run.forceFill({ state: 'cancelled', agent, finished_at: now() });
                this.engine.log(run, null, 'warning', `Nobody approved it within ${AgentRuns.APPROVAL_HOURS} hours, so it didn’t run.`);
                await run.save();
                const workflow = await run.related<Workflow>('workflow');
                await Activity.system(workflow.workspace_id, 'workflow.expire', workflow.name, null, { run: run.id, ...AgentRuns.meta(agent) });

                return true;
            });
            expired += done ? 1 : 0;
        }

        return expired;
    }

    /** The run's own agent column ($run->agent), without the coding-agent fallback. */
    private static recordOf(run: WorkflowRun): AgentRecord | null {
        const agent = run.agent as unknown;
        return isArr(agent) && !Array.isArray(agent) ? (agent as AgentRecord) : null;
    }

    private async lockWaiting(run: WorkflowRun): Promise<void> {
        const locked = await WorkflowRun.query().lockForUpdate().find(run.id);
        if (locked === null || locked.state !== AgentRuns.STATE) {
            throw new RuntimeException('This run isn’t waiting for approval any more.');
        }
        run.setRawAttributes(locked.getAttributes(), true);
        if (run.started_at.lt(now().subHours(AgentRuns.APPROVAL_HOURS))) {
            throw new RuntimeException(`This request expired: nobody approved it within ${AgentRuns.APPROVAL_HOURS} hours.`);
        }
    }
}
