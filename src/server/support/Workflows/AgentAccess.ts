/**
 * App\Support\Workflows\AgentAccess (app/Support/Workflows/AgentAccess.php): whether AI agents
 * (the Fixes agent, Ask AI, MCP and API clients) may run a workflow: never (off), with a
 * person's approval each time (ask), or on their own (auto). A workflow with a step that stops
 * or destroys something is never auto.
 */
import type { Workflow } from '@/server/models/Workflow';
import { isArr } from '@/server/support/Ai/php';

type GraphLike = { nodes?: unknown; edges?: unknown } | null | undefined;

export type AgentAccessLevel = 'off' | 'ask' | 'auto';

export class AgentAccess {
    static readonly phpClass = 'App\\Support\\Workflows\\AgentAccess';

    static readonly OFF = 'off';
    static readonly ASK = 'ask';
    static readonly AUTO = 'auto';

    static readonly LEVELS: readonly AgentAccessLevel[] = ['off', 'ask', 'auto'];

    /** Steps that stop, replace or remove things, or run code: an agent never runs them without a person. */
    static readonly DESTRUCTIVE: readonly string[] = ['stop', 'command', 'promote', 'copy_data', 'release', 'agent'];

    static destructive(kind: string): boolean {
        return AgentAccess.DESTRUCTIVE.includes(kind);
    }

    /** The kinds of its destructive steps, once each. */
    static destructiveKinds(graph: GraphLike): string[] {
        const nodes = isArr(graph) && isArr(graph.nodes) ? Object.values(graph.nodes as object) : [];
        const kinds = nodes.map((node) => (isArr(node) ? String((node as Record<string, unknown>).kind ?? '') : '')).filter((kind) => AgentAccess.destructive(kind));

        return [...new Set(kinds)];
    }

    static ceiling(graph: GraphLike): AgentAccessLevel {
        return AgentAccess.destructiveKinds(graph).length === 0 ? 'auto' : 'ask';
    }

    static clamp(access: string | null | undefined, graph: GraphLike): AgentAccessLevel {
        const level: AgentAccessLevel = (AgentAccess.LEVELS as readonly string[]).includes(access ?? '') ? (access as AgentAccessLevel) : 'off';

        return level === 'auto' && AgentAccess.ceiling(graph) === 'ask' ? 'ask' : level;
    }

    static of(workflow: Workflow): AgentAccessLevel {
        return workflow.internal ? 'off' : AgentAccess.clamp(workflow.agent_access, workflow.graph);
    }
}
