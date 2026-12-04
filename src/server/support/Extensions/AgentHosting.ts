/**
 * App\Support\Extensions\AgentHosting and NoAgentHosting: a package's machines for agent tasks.
 * Bound under `agentHosting` (AppServiceProvider binds NoAgentHosting when nothing else does).
 */
import { app } from '@/server/laravel/container';
import type { AgentTask } from '@/server/models/AgentTask';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

export interface AgentHostingOffer {
    label: string;
    detail: string;
    price: string | null;
    balance: string | null;
    hasTime: boolean;
    ready: boolean;
    refusal: string | null;
    buyUrl: string | null;
    packs: { packs: number; hours: number; price: string }[];
    concurrent: number;
    minimum: number;
}

export interface AgentHostingProgress {
    steps: { key: string; label: string; state: string }[];
    startedAt: string | null;
    region: string | null;
    waiting: number;
    error: string | null;
}

export interface AgentHosting {
    offer(workspace: Workspace, user: User): AgentHostingOffer | null | Promise<AgentHostingOffer | null>;
    /** The machine and container a new task runs in; throws when the workspace can't use it now. */
    place(workspace: Workspace, user: User, agents: number): [Machine, string] | Promise<[Machine, string]>;
    refusal(task: AgentTask, count: number): string | null | Promise<string | null>;
    progress(task: AgentTask): AgentHostingProgress | null | Promise<AgentHostingProgress | null>;
}

export class NoAgentHosting implements AgentHosting {
    offer(): null {
        return null;
    }

    place(): never {
        throw new Error('Agents can only run on your own machines here.');
    }

    refusal(): null {
        return null;
    }

    progress(): null {
        return null;
    }
}

/** app(AgentHosting::class). */
export function agentHosting(): AgentHosting {
    return app.bound('agentHosting') ? app.make<AgentHosting>('agentHosting') : new NoAgentHosting();
}
