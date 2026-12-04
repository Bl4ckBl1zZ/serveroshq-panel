/**
 * App\Support\Integrations\Ai\AiAccounts (app/Support/Integrations/Ai/AiAccounts.php).
 *
 * Keeps one integration row beside each AI key, so a key connected in
 * Settings › AI and MCP has an account page and one connected on the
 * Integrations page shows in Settings. The key itself is only ever in
 * workspace_ai_keys; the row holds what the provider said about the account.
 */
import { Gate } from '@/server/auth/gate';
import { now } from '@/server/laravel/clock';
import { __ as t } from '@/server/laravel/translator';
import { Integration } from '@/server/models/Integration';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceAiKey } from '@/server/models/WorkspaceAiKey';
import { AiFeatures } from '@/server/support/Ai/AiFeatures';
import { AiProviders, PROVIDERS } from '@/server/support/Ai/AiProviders';
import { AiUsageLog } from '@/server/support/Ai/AiUsageLog';
import { elvis } from '@/server/support/Ai/php';
import { app } from '@/server/laravel/container';
import type { Provider } from '../Provider';
import type { AiModelProvider } from './AiModelProvider';


export class AiAccounts {
    static readonly PROVIDERS = ['anthropic', 'openai', 'openrouter', 'ollama'] as const;

    /** Adds the missing rows for keys connected before, and drops rows whose key is gone. */
    static async sync(workspace: Workspace): Promise<void> {
        const keys = new Map<string, WorkspaceAiKey>();
        for (const key of await WorkspaceAiKey.query().where('workspace_id', workspace.id).whereIn('provider', AiAccounts.PROVIDERS).get()) keys.set(key.provider, key);
        const rows = new Map<string, Integration>();
        for (const row of await workspace.integrations().whereIn('provider', AiAccounts.PROVIDERS).get()) rows.set(row.provider, row);

        for (const [provider, row] of rows) {
            if (!keys.has(provider)) await row.delete();
        }
        for (const [provider, key] of keys) {
            if (!rows.has(provider)) await AiAccounts.linked(workspace, provider, {}, key.user_id, key);
        }
    }

    /**
     * The row for a key that was just connected or changed. With meta, it was just
     * checked; a key found without a row keeps its own dates.
     */
    static async linked(
        workspace: Workspace,
        provider: string,
        meta: Record<string, string | number | boolean | null>,
        by: User | number | null = null,
        found: WorkspaceAiKey | null = null,
    ): Promise<Integration> {
        const row =
            (await workspace.integrations().where('provider', provider).first()) ??
            workspace.integrations().make({
                provider,
                label: PROVIDERS[provider].label,
                credentials: [], // PHP's empty array, stored as `[]`
                fingerprint: Integration.fingerprintOf(provider, { workspace: String(workspace.id) }),
                created_by: by instanceof User ? by.id : by,
            });
        const checked = Object.keys(meta).length > 0;
        row.forceFill({
            meta: { ...(row.meta ?? {}), ...meta },
            status: Integration.CONNECTED,
            last_checked_at: checked ? now() : (row.last_checked_at ?? found?.verified_at ?? null),
            last_error: null,
        });
        if (!row.exists && found !== null && found.created_at !== null) {
            row.created_at = found.created_at.toImmutable();
        }
        await row.save();

        return row;
    }

    static async unlinked(workspace: Workspace, provider: string): Promise<void> {
        await workspace.integrations().where('provider', provider).delete();
    }

    /** The features that run on a provider's key now. */
    static async usedBy(workspace: Workspace, provider: string): Promise<string[]> {
        const used: string[] = [];
        for (const row of await AiFeatures.rows(workspace)) {
            if (await AiAccounts.runsOn(row, workspace, provider)) used.push(row.label);
        }
        return used;
    }

    /** One line for the Connected list: which features run on the key. */
    static async summary(workspace: Workspace, provider: string): Promise<string> {
        const features = await AiAccounts.usedBy(workspace, provider);
        switch (features.length) {
            case 0:
                return t('Used when you pick its models');
            case 1:
                return t('Used by :feature', { feature: features[0] });
            case 2:
                return t('Used by :first and :second', { first: features[0], second: features[1] });
            default:
                return t('Used by :first and :count more', { first: features[0], count: features.length - 1 });
        }
    }

    private static async runsOn(row: { key: string; choice: string | null }, workspace: Workspace, provider: string): Promise<boolean> {
        if (AiFeatures.coding(row.key)) {
            return row.choice !== null && row.choice.startsWith(provider + ':');
        }

        return (await AiProviders.make().forFeature(workspace, row.key)).provider === provider;
    }

    /** What the key does in this workspace, for the account page. */
    static async usageLines(workspace: Workspace, provider: string): Promise<string[]> {
        const ai = AiProviders.make();
        const lines: string[] = [];
        for (const row of await AiFeatures.rows(workspace)) {
            if (AiFeatures.coding(row.key)) {
                if (row.choice !== null && row.choice.startsWith(provider + ':')) {
                    lines.push(t(':feature run :agent with :model when they don’t pick one.', { feature: row.label, agent: AiFeatures.agentName(provider), model: row.choice.slice(provider.length + 1) }));
                }
                continue;
            }
            const uses = await ai.forFeature(workspace, row.key);
            if (uses.provider === provider) {
                lines.push(t(':feature uses :model from this account.', { feature: row.label, model: uses.model }));
            }
        }
        const last: Record<string, string> = {
            anthropic: 'Claude Code agents get this key when they run.',
            openai: 'Codex agents get this key when they run.',
            openrouter: 'OpenCode agents on openrouter/ models get this key when they run.',
        };
        lines.push(t(last[provider] ?? 'OpenCode agents on ollama/ models use this Ollama.'));

        return lines;
    }

    /**
     * The account page's AI part: the key's models, the model each feature
     * uses, and the last 30 days of tokens.
     */
    static async page(integration: Integration, provider: AiModelProvider): Promise<Record<string, unknown>> {
        const workspace = (await integration.related<Workspace>('workspace')) as Workspace;
        const ai = AiProviders.make();
        const key = await ai.key(workspace, provider.key());

        return {
            kind: 'ai',
            provider: provider.key(),
            models: key === null ? [] : await ai.models(key),
            defaultModel: key === null ? null : elvis(key.model, PROVIDERS[provider.key()].model),
            ...(await AiFeatures.props(workspace)),
            usage: await AiUsageLog.summary(workspace, provider.key()),
            canManage: await Gate.allows('manageSettings', workspace),
        };
    }

    static provider(key: string): AiModelProvider | null {
        // IntegrationProviders through the container: importing it here would close an import cycle.
        const provider = app.make<{ find(key: string): Provider | null }>('App\\Support\\Integrations\\IntegrationProviders').find(key);

        return provider !== null && (AiProviders.PROVIDERS[provider.key()] !== undefined && provider.implements('KeepsCredentials')) ? (provider as AiModelProvider) : null;
    }
}
