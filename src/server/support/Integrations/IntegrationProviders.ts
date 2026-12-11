/**
 * App\Support\Integrations\IntegrationProviders (#[Singleton]): every provider a
 * workspace can connect, by its catalogue key, in PHP's order. Resolved through the
 * container, so Integration.integrationProvider() (PHP's provider()) finds it without a
 * module cycle; another package registers its own with register().
 *
 *   IntegrationProviders.make().get('slack').name()   // 'Slack'
 */
import { app } from '@/server/laravel/container';
import { AnthropicProvider } from './Ai/AnthropicProvider';
import { OllamaProvider } from './Ai/OllamaProvider';
import { OpenAiProvider } from './Ai/OpenAiProvider';
import { OpenRouterProvider } from './Ai/OpenRouterProvider';
import { AwsProvider } from './Aws/AwsProvider';
import { BackblazeProvider } from './Backblaze/BackblazeProvider';
import { CloudflareProvider } from './Cloudflare/CloudflareProvider';
import { DigitalOceanProvider } from './DigitalOcean/DigitalOceanProvider';
import { DiscordProvider } from './Discord/DiscordProvider';
import { DockerHubProvider } from './DockerHub/DockerHubProvider';
import { GitLabProvider } from './GitLab/GitLabProvider';
import { GrafanaProvider } from './Grafana/GrafanaProvider';
import { HetznerProvider } from './Hetzner/HetznerProvider';
import { LinearProvider } from './Linear/LinearProvider';
import { N8nProvider } from './N8n/N8nProvider';
import { NetbirdProvider } from './Netbird/NetbirdProvider';
import { OpenBaoProvider } from './OpenBao/OpenBaoProvider';
import { OVHcloudProvider } from './OVHcloud/OVHcloudProvider';
import { PagerDutyProvider } from './PagerDuty/PagerDutyProvider';
import type { Provider } from './Provider';
import { ProxmoxProvider } from './Proxmox/ProxmoxProvider';
import { R2Provider } from './R2/R2Provider';
import { RailwayProvider } from './Railway/RailwayProvider';
import { SentryProvider } from './Sentry/SentryProvider';
import { SlackProvider } from './Slack/SlackProvider';
import { TailscaleProvider } from './Tailscale/TailscaleProvider';
import { TeamsProvider } from './Teams/TeamsProvider';
import { VultrProvider } from './Vultr/VultrProvider';

export class IntegrationProviders {
    static readonly KEY = 'App\\Support\\Integrations\\IntegrationProviders';

    private readonly providers = new Map<string, Provider>();

    constructor() {
        this.register(new HetznerProvider());
        this.register(new DigitalOceanProvider());
        this.register(new VultrProvider());
        this.register(new AwsProvider());
        this.register(new OVHcloudProvider());
        this.register(new ProxmoxProvider());
        this.register(new RailwayProvider());
        this.register(new CloudflareProvider());
        this.register(new SentryProvider());
        this.register(new PagerDutyProvider());
        this.register(new LinearProvider());
        this.register(new DiscordProvider());
        this.register(new SlackProvider());
        this.register(new TeamsProvider());
        this.register(new GitLabProvider());
        this.register(new DockerHubProvider());
        this.register(new TailscaleProvider());
        this.register(new NetbirdProvider());
        this.register(new BackblazeProvider());
        this.register(new R2Provider());
        this.register(new AnthropicProvider());
        this.register(new OpenAiProvider());
        this.register(new OpenRouterProvider());
        this.register(new OllamaProvider());
        this.register(new N8nProvider());
        this.register(new GrafanaProvider());
        this.register(new OpenBaoProvider());
    }

    static make(): IntegrationProviders {
        return app.make<IntegrationProviders>(IntegrationProviders.KEY);
    }

    register(provider: Provider): void {
        this.providers.set(provider.key(), provider);
    }

    find(key: string): Provider | null {
        return this.providers.get(key) ?? null;
    }

    get(key: string): Provider {
        const provider = this.providers.get(key);
        if (provider === undefined) throw new Error(`No integration provider is built for ${key}.`);
        return provider;
    }

    /** In registration order, by key. */
    all(): Record<string, Provider> {
        return Object.fromEntries(this.providers);
    }
}

app.singleton(IntegrationProviders.KEY, () => new IntegrationProviders());
