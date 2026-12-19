/**
 * App\Support\Integrations\WorkspaceIntegrations: what the Integrations page shows for a
 * workspace and person: every catalogue entry with whether it's connected and what its
 * button does, the Connected list, and the providers they may connect. It reads the
 * accounts connected through a provider, and what the panel already does another way
 * (GitHub installations, tunnels, registries, the alert webhook and Telegram, workflow
 * HTTP steps, backup destinations, AI keys).
 *
 *   await new WorkspaceIntegrations().props(workspace, user);
 */
import { Gate } from '@/server/auth/gate';
import { BackupDestination } from '@/server/models/BackupDestination';
import { ContainerRegistry } from '@/server/models/ContainerRegistry';
import { Integration } from '@/server/models/Integration';
import { IntegrationBucket } from '@/server/models/IntegrationBucket';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceAiKey } from '@/server/models/WorkspaceAiKey';
import { __ as t } from '@/server/laravel/translator';
import { Edition } from '@/server/support/Edition';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { CloudflareTunnel } from '@/server/support/Machines/CloudflareTunnel';
import { TelegramAlerts } from '../Monitors/TelegramAlerts';
import { AiAccounts } from './Ai/AiAccounts';
import { IntegrationCatalogue } from './IntegrationCatalogue';
import { IntegrationProviders } from './IntegrationProviders';
import { asList, asRecord, parseUrl } from './php';
import type { Provider } from './Provider';
import { TelegramWebhooks } from './Telegram/TelegramWebhooks';

export type Target = { href?: string; alerts?: boolean };

export interface Connection {
    key: string;
    name: string;
    logo: string | null;
    detail: string;
    target: Target | null;
    failing?: boolean;
}

interface Account {
    id: number;
    label: string;
    href: string;
    detail: string;
    failing: boolean;
}

interface State {
    connected: boolean;
    detail: string | null;
    manage: Target | null;
    setup: Target | null;
    ability: string;
    hint?: { text: string; href: string | null; label: string | null };
    connect?: string;
    connectPath?: string;
    accounts?: Account[];
    /** whether a second account of the provider can be connected */
    multiple?: boolean;
    note?: string;
}

const S3_PROVIDERS: [RegExp, string | null, string, string][] = [
    [/r2\.cloudflarestorage\.com/, 'r2', 'Cloudflare R2', 'cloudflare'],
    [/backblazeb2\.com/, 'backblaze', 'Backblaze B2', 'backblaze'],
    [/amazonaws\.com/, null, 'Amazon S3', 'aws'],
    [/digitaloceanspaces\.com/, null, 'DigitalOcean Spaces', 'digitalocean'],
    [/hetzner|your-objectstorage\.com/, null, 'Hetzner Object Storage', 'hetzner'],
    [/wasabisys\.com/, null, 'Wasabi', 'wasabi'],
    [/vultrobjects\.com/, null, 'Vultr Object Storage', 'vultr'],
    [/linodeobjects\.com/, null, 'Linode Object Storage', 'linode'],
];

export class WorkspaceIntegrations {
    static readonly MACHINES = 'manageMachines';

    static readonly SETTINGS = 'manageSettings';

    private workspace!: Workspace;
    private user!: User;
    private machines = false;
    private extras: Connection[] = [];

    async props(workspace: Workspace, user: User): Promise<{ integrations: Record<string, unknown>[]; connections: Connection[]; canConnect: boolean; providers: Record<string, Record<string, unknown>> | [] }> {
        this.workspace = workspace;
        this.user = user;
        this.machines = await Gate.forUser(user).allows(WorkspaceIntegrations.MACHINES, workspace);
        this.extras = [];
        await AiAccounts.sync(workspace);
        const registry = IntegrationProviders.make();

        const states: Record<string, State> = {
            github: await this.github(),
            cloudflare: await this.cloudflare(),
            'docker-hub': await this.registries(),
            ...(await this.chat()),
            pagerduty: await this.pagerDuty(),
            ...(await this.storage()),
            ...(await this.ai()),
        };
        for (const [key, state] of Object.entries(await this.accounts())) {
            states[key] = key in states ? await this.besidePanelState(key, states[key], state) : state;
        }
        for (const [key, provider] of Object.entries(registry.all())) {
            const note = key in states && states[key].accounts === undefined && !provider.available() ? provider.unavailableNote() : null;
            if (note !== null) states[key].note = note;
        }

        const canConnect = this.machines || (await Gate.forUser(user).allows(WorkspaceIntegrations.SETTINGS, workspace));
        const integrations: Record<string, unknown>[] = [];
        const connections: Connection[] = [];

        for (const entry of IntegrationCatalogue.all()) {
            const state = states[entry.key] ?? null;
            const allowed = state !== null && (await Gate.forUser(user).allows(state.ability, workspace));
            const connected = state !== null && state.connected;

            integrations.push({
                ...entry,
                connected,
                attention: state?.accounts?.some((account) => account.failing) ?? false,
                action: WorkspaceIntegrations.action(state, connected, allowed, canConnect),
                note: state?.note ?? null,
            });

            if (connected && state.accounts !== undefined) {
                for (const account of state.accounts) {
                    connections.push({
                        key: 'integration-' + account.id,
                        name: account.label,
                        logo: entry.logo,
                        detail: account.detail,
                        target: allowed ? { href: account.href } : null,
                        failing: account.failing,
                    });
                }
            } else if (connected) {
                connections.push({
                    key: entry.key,
                    name: entry.name,
                    logo: entry.logo,
                    detail: String(state.detail ?? ''),
                    target: allowed ? state.manage : null,
                });
            }
        }

        const providers: Record<string, Record<string, unknown>> = {};
        for (const [key, provider] of Object.entries(registry.all())) {
            if (await Gate.forUser(user).allows(provider.ability(), workspace)) {
                providers[key] = { ...provider.toArray(), ...(await this.reuse(provider)) };
            }
        }

        // An empty PHP array is a JSON list: a person who may connect nothing gets [].
        return { integrations, connections: [...connections, ...this.extras], canConnect, providers: Object.keys(providers).length === 0 ? [] : providers };
    }

    private static action(state: State | null, connected: boolean, allowed: boolean, canConnect: boolean): Record<string, unknown> | null {
        if (state !== null && state.connect !== undefined) {
            const accounts = state.accounts ?? [];
            if (!allowed) return null;
            if (accounts.length === 0 && state.connectPath !== undefined) return { label: t('Connect'), href: state.connectPath };
            if (accounts.length === 0) return { label: t('Connect'), connect: state.connect };
            if (accounts.length === 1 && state.multiple === false) return { label: t('Manage'), href: accounts[0].href };
            return {
                label: t('Manage'),
                connect: state.connect,
                ...(state.connectPath !== undefined ? { connectPath: state.connectPath } : {}),
                accounts: accounts.map((a) => ({ id: a.id, label: a.label, href: a.href })),
            };
        }
        if (state === null || (state.setup === null && !connected)) {
            return canConnect ? { label: t('Connect'), unavailable: true, ...(state?.hint !== undefined ? { hint: state.hint } : {}) } : null;
        }
        if (!allowed) return null;
        const target = connected ? state.manage : state.setup;

        return target === null ? null : { label: connected ? t('Manage') : t('Connect'), ...target };
    }

    /**
     * A built provider whose catalogue key the panel already uses another way (Cloudflare
     * tunnels): its accounts take the row, and what the panel does stays in the Connected
     * list beside them.
     */
    private async besidePanelState(key: string, panel: State, accounts: State): Promise<State> {
        if (panel.connected) {
            const entry = IntegrationCatalogue.all().find((e) => e.key === key);
            this.extras.push({
                key,
                name: entry?.name ?? key,
                logo: entry?.logo ?? null,
                detail: String(panel.detail ?? ''),
                target: (await Gate.forUser(this.user).allows(panel.ability, this.workspace)) ? panel.manage : null,
            });
        }

        return { ...accounts, connected: accounts.connected || panel.connected };
    }

    /** The accounts connected through a built provider (Hetzner Cloud...). */
    private async accounts(): Promise<Record<string, State>> {
        const rows = await this.workspace.integrations().orderBy('created_at').orderBy('id').get();
        const connected = new Map<string, Integration[]>();
        for (const row of rows) connected.set(row.provider, [...(connected.get(row.provider) ?? []), row]);
        const states: Record<string, State> = {};

        for (const [key, provider] of Object.entries(IntegrationProviders.make().all())) {
            const accounts: Account[] = [];
            for (const integration of connected.get(key) ?? []) {
                const attention = provider.attention(integration) ?? (integration.status === Integration.FAILING ? t('Needs a new token') : null);
                accounts.push({
                    id: integration.id,
                    label: integration.label,
                    href: '/integrations/' + integration.id,
                    detail: attention ?? await provider.summary(integration),
                    failing: attention !== null,
                });
            }
            const first = accounts[0] ?? null;
            if (first === null && !provider.available()) continue;

            const path = provider.connectPath();
            states[key] = {
                connected: first !== null,
                detail: first?.detail ?? null,
                manage: first === null ? null : { href: first.href },
                setup: null,
                ability: provider.ability(),
                connect: key,
                ...(path !== null ? { connectPath: path } : {}),
                accounts,
                multiple: provider.multipleAccounts(),
            };
        }

        return states;
    }

    /** The connected accounts whose token a provider can use instead of a new one. */
    private async reuse(provider: Provider): Promise<Record<string, unknown>> {
        const of = provider.reusesTokenOf();
        const other = of === null ? null : IntegrationProviders.make().find(of);
        if (other === null || of === null) return {};
        const accounts = await this.workspace.integrations().where('provider', of).where('status', Integration.CONNECTED).orderBy('label').get();

        return accounts.length === 0 ? {} : { reuse: { provider: other.name(), accounts: accounts.map((i) => ({ id: i.id, label: i.label })) } };
    }

    private async github(): Promise<State> {
        const installations = await this.workspace.githubInstallations().orderBy('account_login').get();
        const first = installations[0] ?? null;
        let detail: string | null = null;

        if (first !== null) {
            const repositories = first.repository_ids === null ? null : asList(first.repository_ids).length;
            const reach = repositories === null ? t('all repositories') : repositories === 1 ? t('1 repository') : t(':count repositories', { count: repositories });
            const others = installations.length - 1;
            detail =
                others === 0
                    ? `${first.account_login} · ${reach}`
                    : others === 1
                      ? t(':name and 1 more account', { name: first.account_login })
                      : t(':name and :count more accounts', { name: first.account_login, count: others });
        }

        let setup: Target | null = null;
        if (await GitHubApp.enabled()) setup = { href: '/settings/github/connect' };
        else if (Edition.selfHosted() && (await Edition.installAdmin(this.user, this.workspace))) setup = { href: '/settings/github/app' };

        return {
            connected: first !== null,
            detail,
            manage: { href: '/settings/general#github' },
            setup,
            ability: WorkspaceIntegrations.MACHINES,
            ...(setup === null && Edition.selfHosted()
                ? { hint: { text: t('Whoever runs this ServerOS install can set up the GitHub App first.'), href: null, label: null } }
                : {}),
        };
    }

    private async cloudflare(): Promise<State> {
        const machines = await this.workspace.machines().whereNotNull('tunnel').orderBy('name').get();
        const tunnelled = machines.filter((machine) => (asRecord(machine.tunnel).provider ?? 'cloudflare') === 'cloudflare');
        const first = tunnelled[0] ?? null;

        return {
            connected: first !== null,
            detail: first === null ? null : tunnelled.length === 1 ? t('Tunnel on :machine', { machine: first.name }) : t('Tunnels on :count machines', { count: tunnelled.length }),
            manage: { href: tunnelled.length === 1 && first !== null ? `/machines/${first.id}/settings` : '/machines' },
            setup: null,
            ability: WorkspaceIntegrations.MACHINES,
            ...(CloudflareTunnel.offered()
                ? { hint: { text: t('You can already serve a machine’s apps through a Cloudflare Tunnel from its settings.'), href: '/machines', label: t('Open machines') } }
                : {}),
        };
    }

    private async registries(): Promise<State> {
        const registries = await this.workspace.containerRegistries().orderBy('host').get();
        const hub = registries.find((r) => r.host === ContainerRegistry.DOCKER_HUB && r.integration_id === null) ?? null;
        const signedIn = (registry: ContainerRegistry): string => (this.machines ? t('Signed in as :name', { name: registry.username }) : t('Private images'));

        for (const registry of registries) {
            if (registry.host !== ContainerRegistry.DOCKER_HUB) {
                this.extras.push({
                    key: 'registry-' + registry.id,
                    name: registry.label(),
                    logo: registry.host === 'ghcr.io' ? 'github' : 'docker',
                    detail: signedIn(registry),
                    target: this.machines ? { href: '/settings/general#registries' } : null,
                });
            }
        }

        return {
            connected: hub !== null,
            detail: hub !== null ? signedIn(hub) : null,
            manage: { href: '/settings/general#registries' },
            setup: { href: '/settings/general#registries' },
            ability: WorkspaceIntegrations.MACHINES,
        };
    }

    private async chat(): Promise<{ slack: State; discord: State; telegram: State }> {
        const webhook = this.workspace.alert_webhook_url;
        const url = typeof webhook === 'string' && webhook !== '' ? webhook : null;
        const host = url === null ? null : (parseUrl(url)?.host ?? '').toLowerCase();
        const brand = host === null || url === null ? null : WorkspaceIntegrations.chatBrand(url);
        const workflows = await this.workflowsCalling((u) => WorkspaceIntegrations.chatBrand(u));
        const alerts: Target = { alerts: true };

        const state = (key: string, webhookBrand: string | null): State => {
            const using = workflows.get(key) ?? [];
            const viaAlerts = webhookBrand === key;

            return {
                connected: viaAlerts || using.length > 0,
                detail: this.usedBy(viaAlerts ? t('Alerts to your channel') : null, using),
                manage: viaAlerts || using.length === 0 ? alerts : WorkspaceIntegrations.workflowTarget(using),
                setup: alerts,
                ability: WorkspaceIntegrations.MACHINES,
            };
        };

        if (url !== null && brand === null) {
            this.extras.push({
                key: 'webhook',
                name: t('Webhook'),
                logo: null,
                detail: this.machines ? t('Alerts to :host', { host: String(host) }) : t('Alerts'),
                target: this.machines ? alerts : null,
            });
        }

        const telegram = TelegramAlerts.configured(this.workspace);
        let detail: string | null;
        if (!telegram) detail = null;
        else if (!this.machines) detail = t('Alerts');
        else if ((await TelegramWebhooks.answering(this.workspace)) !== null) detail = t('Alerts and commands in :chat', { chat: String(this.workspace.alert_telegram_chat ?? '') });
        else detail = t('Alerts to :chat', { chat: String(this.workspace.alert_telegram_chat ?? '') });

        return {
            slack: state('slack', brand),
            discord: state('discord', brand),
            telegram: { connected: telegram, detail, manage: alerts, setup: alerts, ability: WorkspaceIntegrations.MACHINES },
        };
    }

    private async pagerDuty(): Promise<State> {
        const using =
            (
                await this.workflowsCalling((url, body) =>
                    (parseUrl(url)?.host ?? '').toLowerCase() === 'events.pagerduty.com' && !body.includes('YOUR_ROUTING_KEY') ? 'pagerduty' : null,
                )
            ).get('pagerduty') ?? [];

        return {
            connected: using.length > 0,
            detail: this.usedBy(null, using),
            manage: WorkspaceIntegrations.workflowTarget(using),
            setup: { href: '/workflows?new' },
            ability: WorkspaceIntegrations.MACHINES,
        };
    }

    private async storage(): Promise<{ backblaze: State; r2: State }> {
        // The linked destinations' ids, read first (PHP passes the subquery to whereNotIn).
        const linked = (await IntegrationBucket.query().whereNotNull('backup_destination_id').pluck('backup_destination_id')) as unknown as number[];
        const destinations = await this.workspace
            .backupDestinations()
            .whereNotIn('id', linked)
            .with({ machines: (q) => q.orderBy('name') }, 'machine')
            .orderBy('name')
            .get();
        const known: Record<'backblaze' | 'r2', BackupDestination[]> = { backblaze: [], r2: [] };

        for (const destination of destinations) {
            const [catalogue, label, logo] = await WorkspaceIntegrations.storageKind(destination);
            if (catalogue !== null) {
                known[catalogue as 'backblaze' | 'r2'].push(destination);
                continue;
            }
            this.extras.push({
                key: 'backups-' + destination.id,
                name: label,
                logo,
                detail: WorkspaceIntegrations.backupsOf(await destination.related<Machine[]>('machines')),
                target: this.machines ? { href: '/backups/destinations' } : null,
            });
        }

        const state = async (using: BackupDestination[]): Promise<State> => {
            const machines: Machine[] = [];
            for (const d of using) {
                for (const m of await d.related<Machine[]>('machines')) if (!machines.some((x) => x.id === m.id)) machines.push(m);
            }
            return {
                connected: using.length > 0,
                detail: using.length === 0 ? null : WorkspaceIntegrations.backupsOf(machines),
                manage: { href: '/backups/destinations' },
                setup: { href: '/backups/destinations' },
                ability: WorkspaceIntegrations.MACHINES,
            };
        };

        return { backblaze: await state(known.backblaze), r2: await state(known.r2) };
    }

    /**
     * Anthropic, OpenAI, OpenRouter and Ollama keys are accounts of their own providers
     * (AiAccounts). An OpenAI-compatible key from Settings that points at OpenRouter or an
     * Ollama still shows beside them.
     */
    private async ai(): Promise<Record<string, State>> {
        const custom = await WorkspaceAiKey.query().where('workspace_id', this.workspace.id).where('provider', 'custom').first();
        if (custom === null) return {};
        const settings: Target = { href: '/settings/mcp' };
        const detail = await AiAccounts.summary(this.workspace, 'custom');
        const kind = WorkspaceIntegrations.compatibleKind(String(custom.base_url ?? ''));

        if (kind === null) {
            this.extras.push({
                key: 'ai-custom',
                name: t('OpenAI-compatible'),
                logo: null,
                detail,
                target: (await Gate.forUser(this.user).allows(WorkspaceIntegrations.SETTINGS, this.workspace)) ? settings : null,
            });
            return {};
        }

        return { [kind]: { connected: true, detail, manage: settings, setup: settings, ability: WorkspaceIntegrations.SETTINGS } };
    }

    static chatBrand(url: string): string | null {
        const host = (parseUrl(url)?.host ?? '').toLowerCase();
        if (host === 'hooks.slack.com') return 'slack';
        if (/(^|\.)discord(app)?\.com$/.test(host)) return 'discord';
        return null;
    }

    static compatibleKind(url: string): string | null {
        const parts = parseUrl(url);
        const host = (parts?.host ?? '').toLowerCase();
        if (host === 'openrouter.ai' || host.endsWith('.openrouter.ai')) return 'openrouter';
        if (host.includes('ollama') || parts?.port === 11434) return 'ollama';
        return null;
    }

    private static async storageKind(destination: BackupDestination): Promise<[string | null, string, string | null]> {
        if (destination.type === 'machine') {
            const machine = await destination.related<Machine | null>('machine');
            return [null, t(':machine over SFTP', { machine: machine?.name ?? destination.name }), machine?.provider ?? null];
        }
        const endpoint = String(asRecord(destination.settings).endpoint ?? '').toLowerCase();
        for (const [pattern, catalogue, label, logo] of S3_PROVIDERS) {
            if (pattern.test(endpoint)) return [catalogue, label, logo];
        }

        return [null, destination.name, null];
    }

    private static backupsOf(machines: Machine[]): string {
        const first = machines[0] ?? null;
        if (first === null) return t('No machine backs up here yet');
        if (machines.length > 1) return t('Backups of :machine and :count more', { machine: first.name, count: machines.length - 1 });
        if (first.backup_schedule === 'daily') return t('Daily backups of :machine', { machine: first.name });
        if (first.backup_schedule === 'weekly') return t('Weekly backups of :machine', { machine: first.name });
        return t('Backups of :machine', { machine: first.name });
    }

    private async workflowsCalling(brand: (url: string, body: string) => string | null): Promise<Map<string, Workflow[]>> {
        const found = new Map<string, Map<number, Workflow>>();
        const workflows = await this.workspace.workflows().where('internal', false).where('enabled', true).orderBy('name').get();
        for (const workflow of workflows) {
            for (const node of asList(asRecord(workflow.graph).nodes ?? [])) {
                const n = asRecord(node);
                const rules = asRecord(n.rules ?? {});
                if ((n.kind ?? null) !== 'http' || typeof rules.url !== 'string' || rules.url === '') continue;
                const key = brand(rules.url, String(rules.body ?? ''));
                if (key !== null) {
                    const list = found.get(key) ?? new Map<number, Workflow>();
                    list.set(workflow.id, workflow);
                    found.set(key, list);
                }
            }
        }

        return new Map([...found].map(([key, list]) => [key, [...list.values()]]));
    }

    private usedBy(alerts: string | null, workflows: Workflow[]): string | null {
        const count = workflows.length;
        if (alerts !== null && count === 0) return alerts;
        if (alerts !== null && count === 1) return t('Alerts and 1 workflow');
        if (alerts !== null) return t('Alerts and :count workflows', { count });
        if (count === 1) return t('Used by :name', { name: String(workflows[0]?.name ?? '') });
        if (count > 1) return t('Used by :count workflows', { count });
        return null;
    }

    private static workflowTarget(workflows: Workflow[]): Target {
        const first = workflows[0] ?? null;
        return { href: workflows.length === 1 && first !== null ? `/workflows/${first.id}` : '/workflows' };
    }
}
