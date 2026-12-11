/**
 * App\Models\Workflow (app/Models/Workflow.php), table `workflows`.
 *
 * `graph` goes through the WorkflowGraph cast: http nodes' url and body rules are
 * encrypted inside the JSON. The webhook token is kept twice: `webhook_hash`
 * (sha256, for the lookup) and `webhook_token` (encrypted, to show the URL again
 * and to compare with hash_equals after the lookup), see port/FACTS.md §2.
 */
import crypto from 'node:crypto';
import type { Carbon } from '@/server/laravel/carbon';
import { config } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, HasMany } from '@/server/orm/relations';
import { WorkflowGraph, type WorkflowGraphValue } from '@/server/casts/WorkflowGraph';
import { HostControl } from '@/server/support/Deploys/HostControl';
import { AgentAccess } from '@/server/support/Workflows/AgentAccess';
import { User } from './User';
import { WorkflowRun } from './WorkflowRun';
import { Workspace } from './Workspace';

export interface WorkflowAttributes {
    id: number;
    workspace_id: number;
    run_as: number | null;
    name: string;
    description: string | null;
    enabled: boolean;
    /** off, ask (an agent's run waits for a person) or auto (AgentAccess). */
    agent_access: string;
    host_control: boolean;
    trigger: string;
    /** null when the stored JSON isn't an object (the cast's get() returns null). */
    graph: WorkflowGraphValue | null;
    webhook_hash: string | null;
    webhook_token: string | null;
    next_run_at: Carbon | null;
    last_run_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    internal: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface Workflow extends WorkflowAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class Workflow extends Model {
    static override table = 'workflows';
    static override phpClass = 'App\\Models\\Workflow';
    static override guarded = ['id', 'workspace_id'];
    static override hidden = ['webhook_token', 'webhook_hash'];
    static override casts = {
        enabled: 'boolean',
        internal: 'boolean',
        host_control: 'boolean',
        graph: WorkflowGraph,
        webhook_token: 'encrypted',
        next_run_at: 'datetime',
        last_run_at: 'datetime',
    } as const;

    static readonly COOLDOWN_SECONDS = 120;
    static readonly RUNS_PER_HOUR = 30;

    /**
     * Its steps run for whoever saved it last, so what they may do to a machine is theirs too:
     * saved through a connection that can't run commands, it deploys nothing that controls a
     * machine (HostControl). Agent access never goes above what its steps allow (AgentAccess).
     */
    protected static override booted(): void {
        this.saving((workflow: Workflow) => {
            if (!workflow.exists || workflow.isDirty(['graph', 'run_as'])) {
                workflow.host_control = HostControl.allowed();
            }
            // A step that stops or destroys something holds agents to asking first.
            workflow.agent_access = AgentAccess.clamp(workflow.agent_access, workflow.graph);
        });
    }

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    runAs(): BelongsTo<User> {
        return this.belongsTo(User, 'run_as', 'id');
    }

    runs(): HasMany<WorkflowRun> {
        return this.hasMany(WorkflowRun, 'workflow_id', 'id');
    }

    triggerNode(): Record<string, unknown> | null {
        const nodes = this.graph?.nodes;
        if (nodes === null || typeof nodes !== 'object') return null;
        for (const node of Object.values(nodes as Record<string, unknown>)) {
            if (node !== null && typeof node === 'object' && (node as Record<string, unknown>).kind === 'trigger') return node as Record<string, unknown>;
        }
        return null;
    }

    triggerRules(): Record<string, unknown> {
        const rules = this.triggerNode()?.rules;
        return rules !== null && typeof rules === 'object' ? (rules as Record<string, unknown>) : {};
    }

    /** A new webhook token ('wh_' + 40 random characters); the caller saves the model. */
    rotateWebhook(): string {
        const token = `wh_${Str.random(40)}`;
        this.webhook_token = token;
        this.webhook_hash = crypto.createHash('sha256').update(token).digest('hex');
        return token;
    }

    webhookUrl(): string | null {
        return this.webhook_token === null ? null : `${String(config('app.url') ?? '').replace(/\/+$/, '')}/api/hooks/workflows/${this.webhook_token}`;
    }
}
