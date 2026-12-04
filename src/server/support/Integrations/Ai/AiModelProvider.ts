/**
 * App\Support\Integrations\Ai\AiModelProvider (app/Support/Integrations/Ai/AiModelProvider.php).
 *
 * An AI provider a workspace brings its own key for. The key lives in
 * workspace_ai_keys, where Settings › AI and MCP keeps it and every feature
 * reads it; the integration row is its account page. See AiAccounts.
 */
import { now } from '@/server/laravel/clock';
import { __ as t } from '@/server/laravel/translator';
import type { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceAiKey } from '@/server/models/WorkspaceAiKey';
import { AiFeatures } from '@/server/support/Ai/AiFeatures';
import { AiProviders, PROVIDERS } from '@/server/support/Ai/AiProviders';
import { codeOf, elvis, numberFormat } from '@/server/support/Ai/php';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { Capability } from '../Capability';
import { ConnectedAccount } from '../ConnectedAccount';
import { IntegrationFailed } from '../IntegrationFailed';
import { Provider, type ProviderContract } from '../Provider';
import { AiAccounts } from './AiAccounts';

export abstract class AiModelProvider extends Provider {
    override readonly contracts: readonly ProviderContract[] = ['HasAccountPage', 'KeepsCredentials'];

    name(): string {
        return PROVIDERS[this.key()].label;
    }

    override multipleAccounts(): boolean {
        return false;
    }

    override ability(): string {
        return 'manageSettings';
    }

    capabilities(): Capability[] {
        return [Capability.AskAi, Capability.ServerFixes, Capability.Readmes, Capability.CodingAgents, Capability.TokenUsage];
    }

    override describe(capability: Capability): string {
        if (capability !== Capability.CodingAgents) return capability.description();
        switch (this.key()) {
            case 'anthropic':
                return t('Claude Code in agents and workflow agent steps gets the key when it runs, so it bills to your account.');
            case 'openai':
                return t('Codex in agents and workflow agent steps gets the key when it runs, so it bills to your account.');
            case 'openrouter':
                return t('OpenCode in agents and workflow agent steps gets the key for openrouter/ models.');
            default:
                return t('OpenCode in agents and workflow agent steps runs ollama/ models on this Ollama.');
        }
    }

    /** The key or token the person typed, from the connect form. */
    protected secret(credentials: Record<string, unknown>): string {
        return String(credentials.key ?? '').trim();
    }

    /** The provider's address, for the providers that have one. */
    protected address(_credentials: Record<string, unknown>): string | null {
        return null;
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        let found;
        try {
            found = await AiProviders.make().account(this.key(), this.secret(credentials), this.address(credentials));
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            const refused = codeOf(e) === 401;
            throw new IntegrationFailed(e.message, refused ? IntegrationFailed.CREDENTIALS : IntegrationFailed.INVALID, refused ? 401 : null, this.fieldFor(refused));
        }
        const meta = { ...found.meta };
        if (this.key() === 'ollama' && found.models[0] !== undefined) {
            meta.first_model = found.models[0].id;
        }

        return new ConnectedAccount(this.name(), meta, this.tidy(credentials));
    }

    /** The connect field an error belongs on. */
    protected fieldFor(_refused: boolean): string | null {
        return null;
    }

    protected tidy(_credentials: Record<string, string>): Record<string, string> {
        return {};
    }

    async keep(integration: Integration, credentials: Record<string, string>, by: User): Promise<void> {
        const secret = this.secret(credentials);
        const first = (integration.meta as Record<string, unknown> | null)?.first_model;
        const model = this.key() === 'ollama' && typeof first === 'string' ? first : null;
        await WorkspaceAiKey.query().updateOrCreate(
            { workspace_id: integration.workspace_id, provider: this.key() },
            {
                key: secret,
                // A short key, like a local Ollama's, would be shown almost whole: keep no hint.
                hint: Buffer.byteLength(secret) >= 8 ? '…' + secret.slice(-4) : '',
                model,
                base_url: this.address(credentials),
                user_id: by.id,
                verified_at: now(),
            },
        );
    }

    async credentials(integration: Integration): Promise<Record<string, string>> {
        const key = await this.stored(integration);

        return key === null ? {} : this.credentialsOf(key);
    }

    protected credentialsOf(key: WorkspaceAiKey): Record<string, string> {
        return { key: key.key };
    }

    protected async stored(integration: Integration): Promise<WorkspaceAiKey | null> {
        return AiProviders.make().key(integration.workspace_id, this.key());
    }

    private async workspaceOf(integration: Integration): Promise<Workspace> {
        return (await integration.related<Workspace>('workspace')) as Workspace;
    }

    override async summary(integration: Integration): Promise<string> {
        return AiAccounts.summary(await this.workspaceOf(integration), this.key());
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const meta = (integration.meta ?? {}) as Record<string, unknown>;
        const key = await this.stored(integration);
        const money = (value: unknown): string => '$' + numberFormat(Number(value), 2);
        const has = (k: string) => meta[k] !== undefined && meta[k] !== null;
        const defaultModel = key !== null ? (elvis(key.model, PROVIDERS[this.key()].model) ?? '') : '';

        return [
            has('organization') ? { label: t('Organization'), value: String(meta.organization) } : null,
            has('workspace') ? { label: t(':provider workspace', { provider: this.name() }), value: String(meta.workspace) } : null,
            has('key_label') ? { label: t('Key name'), value: String(meta.key_label) } : null,
            has('host') ? { label: t('Address'), value: String(meta.host) } : null,
            has('version') ? { label: t('Version'), value: String(meta.version) } : null,
            has('limit') ? { label: t('Credit limit'), value: money(meta.limit) + (has('limit_reset') ? ' · ' + String(meta.limit_reset) : '') } : null,
            has('limit_remaining') ? { label: t('Credit left'), value: money(meta.limit_remaining) } : null,
            has('usage_monthly') ? { label: t('Spent this month'), value: money(meta.usage_monthly) } : null,
            has('free_tier') ? { label: t('Free tier'), value: meta.free_tier ? t('Yes') : t('No') } : null,
            has('models') ? { label: t('Models'), value: String(meta.models) } : null,
            key !== null && defaultModel !== '' ? { label: t('Default model'), value: defaultModel } : null,
            key !== null && key.hint !== '' ? { label: t('Key'), value: key.hint } : null,
        ].filter((f): f is { label: string; value: string } => f !== null);
    }

    override async usage(integration: Integration): Promise<string[]> {
        return AiAccounts.usageLines(await this.workspaceOf(integration), this.key());
    }

    override async dependents(integration: Integration): Promise<string[]> {
        return AiFeatures.fallbacks(await this.workspaceOf(integration), this.key());
    }

    override async disconnect(integration: Integration): Promise<string | null> {
        await AiFeatures.forget(await this.workspaceOf(integration), this.key());
        await WorkspaceAiKey.query().where('workspace_id', integration.workspace_id).where('provider', this.key()).delete();

        return t('Disconnected :name. ServerOS forgot the key, and nothing changed at :provider.', { name: integration.label, provider: this.name() });
    }

    async accountPage(integration: Integration): Promise<Record<string, unknown>> {
        return AiAccounts.page(integration, this);
    }
}
