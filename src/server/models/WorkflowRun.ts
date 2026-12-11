/**
 * App\Models\WorkflowRun (app/Models/WorkflowRun.php), table `workflow_runs`.
 *
 * Keeps its own copy of the workflow's graph (WorkflowGraph cast) as it was when
 * the run started. No timestamps: started_at / finished_at are set by the engine.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { WorkflowGraph, type WorkflowGraphValue } from '@/server/casts/WorkflowGraph';
import { User } from './User';
import { Workflow } from './Workflow';

export type WorkflowRunLogLine = { t: number; node: string | null; level: string; message: string };

/** AuditContext::SUPPORT: who a run started while viewing as someone is credited to. */
const SUPPORT = 'ServerOS Support';

export interface WorkflowRunAttributes {
    id: number;
    workflow_id: number;
    user_id: number | null;
    state: string;
    host_control: boolean;
    trigger: { kind: string; summary: string; data?: Record<string, unknown> };
    /** The AI agent that asked for the run (AgentRuns), or null. */
    agent: Record<string, unknown> | null;
    graph: WorkflowGraphValue | null;
    steps: Record<string, Record<string, unknown>>;
    frontier: string[];
    logs: WorkflowRunLogLine[];
    started_at: Carbon;
    finished_at: Carbon | null;
    wake_at: Carbon | null;
    impersonation_session_id: number | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface WorkflowRun extends WorkflowRunAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class WorkflowRun extends Model {
    static override table = 'workflow_runs';
    static override phpClass = 'App\\Models\\WorkflowRun';
    static override timestamps = false;
    static override guarded = ['id'];
    static override casts = {
        trigger: 'array',
        agent: 'array',
        host_control: 'boolean',
        graph: WorkflowGraph,
        steps: 'array',
        frontier: 'array',
        logs: 'array',
        started_at: 'datetime',
        finished_at: 'datetime',
        wake_at: 'datetime',
    } as const;

    static readonly KEEP_DAYS = 30;

    workflow(): BelongsTo<Workflow> {
        return this.belongsTo(Workflow, 'workflow_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    /**
     * CreditsWhoStartedIt::startedByName(): "ServerOS Support" (through the
     * translator `t`, PHP's __()) when started while viewing as someone, else the user's name.
     */
    async startedByName(t: (text: string) => string = __): Promise<string | null> {
        if (this.impersonation_session_id !== null) return t(SUPPORT);
        const user = await this.related<User | null>('user');
        return user?.name ?? null;
    }

    finished(): boolean {
        return this.state === 'succeeded' || this.state === 'failed' || this.state === 'cancelled';
    }

    /** `t` is the translator for startedByName(). */
    async toPageProps(commandOutput = true, t?: (text: string) => string): Promise<Record<string, unknown>> {
        const shown = this.shown(commandOutput);
        // Loaded here, not at the top: AgentRuns loads the engine, which loads this model.
        const { AgentRuns } = await import('@/server/support/Workflows/AgentRuns');
        const { AgentUndo } = await import('@/server/support/Workflows/AgentUndo');
        return {
            id: this.id,
            state: this.state,
            trigger: this.trigger,
            agent: AgentRuns.props(this),
            undo: await AgentUndo.options(this),
            user: await this.startedByName(t),
            // (object) cast in PHP: always a JSON object, even when empty.
            steps: { ...shown.steps },
            logs: shown.logs,
            startedAt: this.started_at.toIso8601String(),
            finishedAt: this.finished_at?.toIso8601String() ?? null,
            seconds: Math.trunc(this.started_at.diffInSeconds(this.finished_at ?? now())),
        };
    }

    /** The steps and logs, without what commands printed when `commandOutput` is off. */
    shown(commandOutput: boolean): { steps: Record<string, Record<string, unknown>>; logs: WorkflowRunLogLine[] } {
        if (commandOutput) return { steps: { ...(this.steps ?? {}) }, logs: this.logs ?? [] };

        const kinds = new Map<string, unknown>();
        const nodes = this.graph?.nodes;
        if (nodes !== null && typeof nodes === 'object') {
            for (const node of Object.values(nodes as Record<string, Record<string, unknown>>)) {
                kinds.set(String(node.id ?? ''), node.kind ?? null);
            }
        }
        const runsCommands = (node: string | null) => node !== null && (kinds.get(node) === 'command' || kinds.get(node) === 'agent');

        const steps: Record<string, Record<string, unknown>> = {};
        for (const [id, original] of Object.entries(this.steps ?? {})) {
            const step = { ...original };
            if (kinds.get(id) === 'n8n') delete step.response;
            if (runsCommands(id)) {
                delete step.summary;
                if (typeof step.message === 'string') step.message = WorkflowRun.withoutStdout(step.message);
            }
            steps[id] = step;
        }

        const logs: WorkflowRunLogLine[] = [];
        for (const line of this.logs ?? []) {
            if (!runsCommands(line.node)) logs.push(line);
            else if (line.level !== 'info') logs.push({ ...line, message: WorkflowRun.withoutStdout(line.message) });
        }
        return { steps, logs };
    }

    private static withoutStdout(message: string): string {
        const at = message.indexOf('Command finished: ');
        return at === -1 ? message : `${message.slice(0, at)}Command finished`;
    }
}
