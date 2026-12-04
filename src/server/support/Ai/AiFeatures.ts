/**
 * App\Support\Ai\AiFeatures (app/Support/Ai/AiFeatures.php).
 *
 * Every place the panel uses a model, and which provider and model each one
 * runs on. Nothing picked means the first key connected (Anthropic, OpenAI,
 * OpenRouter, Ollama, then an OpenAI-compatible API) or ServerOS's own model.
 * Agents and workflow agent steps run a coding agent on a machine instead:
 * the pick sets their agent and model when the task or step leaves it out.
 */
import { config } from '@/server/laravel/config';
import { __, type Replace } from '@/server/laravel/translator';
import { AgentTask } from '@/server/models/AgentTask';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { WorkspaceAiModel } from '@/server/models/WorkspaceAiModel';
import { filled } from '@/server/support/Integrations/php';
import { AiProviders, PROVIDERS, type ModelOptions } from './AiProviders';
import { elvis } from './php';

export interface FeatureRow {
    key: string;
    label: string;
    about: string;
    choice: string | null;
    uses: string;
    own: boolean;
    providers: string[];
}

const t = (text: string, replace: Replace = {}): string => __(text, replace);

export class AiFeatures {
    static readonly phpClass = 'App\\Support\\Ai\\AiFeatures';

    static readonly ASSISTANT = 'assistant';
    static readonly FIXES = 'fixes';
    static readonly README = 'readme';
    static readonly AGENTS = 'agents';
    static readonly WORKFLOWS = 'workflows';
    static readonly TEST = 'test';
    static readonly OTHER = 'other';

    /** Each feature and the providers it can run on. */
    static readonly ALL: Record<string, string[]> = {
        assistant: ['anthropic', 'openai', 'openrouter', 'ollama', 'custom'],
        fixes: ['anthropic', 'openai', 'openrouter', 'ollama', 'custom'],
        readme: ['anthropic', 'openai', 'openrouter', 'ollama', 'custom'],
        agents: ['anthropic', 'openai', 'openrouter', 'ollama'],
        workflows: ['anthropic', 'openai', 'openrouter', 'ollama'],
    };

    /** The coding agent that runs on each provider's key. */
    static readonly AGENT: Record<string, string> = { anthropic: 'claude', openai: 'codex', openrouter: 'opencode', ollama: 'opencode' };

    static coding(feature: string): boolean {
        return feature === AiFeatures.AGENTS || feature === AiFeatures.WORKFLOWS;
    }

    static label(feature: string): string {
        const labels: Record<string, string> = {
            assistant: 'Ask AI',
            fixes: 'Server fixes',
            readme: 'Machine readmes',
            agents: 'Agents',
            workflows: 'Workflow agent steps',
            test: 'Tests',
        };
        return t(labels[feature] ?? 'Other');
    }

    static about(feature: string): string {
        const about: Record<string, string> = {
            assistant: 'The assistant in the panel. A chat can still pick another model.',
            fixes: 'Looks into a problem on a machine and proposes the steps to fix it.',
            readme: 'Writes the readme on each machine’s page.',
            agents: 'Coding agents you start from the Agents page, when the task doesn’t pick a model.',
            workflows: 'Agent steps in workflows, when the step doesn’t pick a model.',
        };
        return t(about[feature] ?? '');
    }

    /** The pick for a feature, if there is one. */
    static async choice(workspace: Workspace | number, feature: string): Promise<{ provider: string; model: string } | null> {
        const row = await WorkspaceAiModel.query()
            .where('workspace_id', typeof workspace === 'number' ? workspace : workspace.id)
            .where('feature', feature)
            .first();

        return row === null ? null : { provider: row.provider, model: row.model };
    }

    static async choose(workspace: Workspace, feature: string, provider: string | null, model: string | null, by: User | null): Promise<void> {
        if (provider === null || model === null) {
            await WorkspaceAiModel.query().where('workspace_id', workspace.id).where('feature', feature).delete();
            return;
        }
        await WorkspaceAiModel.query().updateOrCreate({ workspace_id: workspace.id, feature }, { provider, model, user_id: by?.id ?? null });
    }

    /** Takes back every pick of a provider whose key is going. */
    static async forget(workspace: Workspace, provider: string): Promise<void> {
        await WorkspaceAiModel.query().where('workspace_id', workspace.id).where('provider', provider).delete();
    }

    /** A coding agent's model name for a provider's model, like openrouter/qwen/qwen3-coder for OpenCode. */
    static agentModel(provider: string, model: string): string {
        return provider === 'openrouter' || provider === 'ollama' ? `${provider}/${model}` : model;
    }

    /**
     * The agent and model a coding feature starts with, when one was picked
     * and its key is still connected.
     */
    static async agentDefault(workspace: Workspace, feature: string): Promise<{ agent: string; model: string; provider: string } | null> {
        const choice = await AiFeatures.choice(workspace, feature);
        if (choice === null || AiFeatures.AGENT[choice.provider] === undefined || (await AiProviders.make().key(workspace, choice.provider)) === null) {
            return null;
        }

        return { agent: AiFeatures.AGENT[choice.provider], model: AiFeatures.agentModel(choice.provider, choice.model), provider: choice.provider };
    }

    /** Each feature with what it uses now, for the picker. */
    static async rows(workspace: Workspace): Promise<FeatureRow[]> {
        const ai = AiProviders.make();
        const rows: FeatureRow[] = [];
        for (const [feature, providers] of Object.entries(AiFeatures.ALL)) {
            const choice = await AiFeatures.choice(workspace, feature);
            const live = choice !== null && (await ai.key(workspace, choice.provider)) !== null ? choice : null;
            let uses: string;
            let own: boolean;
            if (AiFeatures.coding(feature)) {
                uses =
                    live === null
                        ? feature === AiFeatures.AGENTS
                            ? t('The agent and model each task picks')
                            : t('The agent and model each step picks')
                        : t(':agent with :model', { agent: AiFeatures.agentName(live.provider), model: live.model });
                own = live !== null;
            } else {
                const resolved = await ai.forFeature(workspace, feature);
                uses = AiFeatures.describe(resolved);
                own = resolved.own;
            }
            rows.push({
                key: feature,
                label: AiFeatures.label(feature),
                about: AiFeatures.about(feature),
                choice: live === null ? null : `${live.provider}:${live.model}`,
                uses,
                own,
                providers,
            });
        }

        return rows;
    }

    /** The picker's rows and the models of every connected key, read live. */
    static async props(workspace: Workspace): Promise<{ features: FeatureRow[]; options: ModelOptions[] }> {
        return { features: await AiFeatures.rows(workspace), options: await AiProviders.make().modelOptions(workspace) };
    }

    static describe(ai: { provider: string; model: string; own: boolean }): string {
        if (!ai.own) {
            return filled(config('services.groq.key')) ? t('ServerOS’s own model') : t('No model: connect a key');
        }

        return (PROVIDERS[ai.provider]?.label ?? ai.provider) + ' · ' + ai.model;
    }

    /**
     * What changes when a provider's key goes: which features move to
     * another key or to ServerOS's own model, and which agents lose it.
     */
    static async fallbacks(workspace: Workspace, provider: string): Promise<string[]> {
        const ai = AiProviders.make();
        if ((await ai.key(workspace, provider)) === null) return [];
        let next: { provider: string; model: string; own: boolean } | null = null;
        for (const other of AiProviders.PREFERENCE) {
            const key = other === provider ? null : await ai.key(workspace, other);
            if (key !== null) {
                next = { provider: other, model: elvis(key.model, PROVIDERS[other].model) ?? '', own: true };
                break;
            }
        }
        const to = AiFeatures.describe(next ?? { provider: 'groq', model: '', own: false });

        const lines: string[] = [];
        for (const feature of Object.keys(AiFeatures.ALL)) {
            if (AiFeatures.coding(feature)) {
                const choice = await AiFeatures.choice(workspace, feature);
                if (choice !== null && choice.provider === provider) {
                    lines.push(t(':feature go back to the agent and model each one picks.', { feature: AiFeatures.label(feature) }));
                }
                continue;
            }
            if ((await ai.forFeature(workspace, feature)).provider === provider) {
                lines.push(t(':feature moves to :to.', { feature: AiFeatures.label(feature), to }));
            }
        }
        if (!(await AiFeatures.runsAgents(workspace))) return lines;
        const agents: Record<string, string> = {
            anthropic: 'Claude Code agents need ANTHROPIC_API_KEY set on their container.',
            openai: 'Codex agents need OPENAI_API_KEY set on their container.',
            openrouter: 'OpenCode agents on OpenRouter models need OPENROUTER_API_KEY set on their container.',
            ollama: 'OpenCode agents on Ollama models go back to the Ollama on their own machine.',
        };
        lines.push(agents[provider] !== undefined ? t(agents[provider]) : '');

        return lines.filter((l) => l !== '');
    }

    private static async runsAgents(workspace: Workspace): Promise<boolean> {
        if (await AgentTask.query().where('workspace_id', workspace.id).exists()) return true;

        for (const workflow of await workspace.workflows().get()) {
            const nodes = workflow.graph?.nodes;
            const list = Array.isArray(nodes) ? nodes : nodes !== null && typeof nodes === 'object' ? Object.values(nodes) : [];
            if (list.some((node) => node !== null && typeof node === 'object' && (node as Record<string, unknown>).kind === 'agent')) return true;
        }

        return false;
    }

    static agentName(provider: string): string {
        switch (AiFeatures.AGENT[provider]) {
            case 'claude':
                return 'Claude Code';
            case 'codex':
                return 'Codex';
            default:
                return 'OpenCode';
        }
    }
}
