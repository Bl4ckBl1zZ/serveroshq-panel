/**
 * App\Support\Integrations\Grafana\GrafanaProvider: Grafana, on Grafana Cloud or self-hosted.
 * ServerOS gets the workspace's metrics into a Prometheus that Grafana reads, either by
 * sending them to Grafana Cloud's OTLP gateway every minute (GrafanaPush) or by letting
 * your own Prometheus scrape /api/metrics with a metrics token, and makes a dashboard of
 * them through the Grafana API (GrafanaDashboards).
 */
import { PER_MINUTE } from '@/server/http/controllers/MetricsController';
import { route } from '@/server/http/router';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import type { Integration } from '@/server/models/Integration';
import type { McpToken } from '@/server/models/McpToken';
import type { Workspace } from '@/server/models/Workspace';
import { MetricsTokens } from '@/server/support/Metrics/MetricsTokens';
import { WorkspaceMetrics } from '@/server/support/Metrics/WorkspaceMetrics';
import { Capability } from '../Capability';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import type { HasAccountPage } from '../HasAccountPage';
import { IntegrationFailed } from '../IntegrationFailed';
import { parseUrl } from '../php';
import { PinnedAddress } from '../PinnedAddress';
import { Provider, type ProviderContract } from '../Provider';
import { GrafanaClient } from './GrafanaClient';
import { GrafanaDashboards } from './GrafanaDashboards';
import { GrafanaPush } from './GrafanaPush';

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);
const ids = (value: unknown): number[] => (Array.isArray(value) ? value : isRow(value) ? Object.values(value) : value === null || value === undefined ? [] : [value]).map((v) => Math.trunc(Number(v)) || 0);

export class GrafanaProvider extends Provider implements HasAccountPage {
    override readonly contracts: readonly ProviderContract[] = ['HasAccountPage'];

    key(): string {
        return 'grafana';
    }

    name(): string {
        return 'Grafana';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'url',
                label: Provider.t('Grafana address'),
                secret: false,
                help: Provider.t('The address you open Grafana at, like https://acme.grafana.net or your own.'),
                placeholder: 'https://acme.grafana.net',
                rules: ['required', 'string', 'max:200'],
            }),
            new ConnectField({
                key: 'token',
                label: Provider.t('Service account token'),
                help: Provider.t(
                    'In Grafana, open Administration › Users and access › Service accounts, add one with the Editor role, and add a token. Give it Admin if you want ServerOS to list your data sources.',
                ),
                linkLabel: Provider.t('How service accounts work'),
                link: 'https://grafana.com/docs/grafana/latest/administration/service-accounts/',
                placeholder: Provider.t('Paste the token'),
                rules: ['required', 'string', 'min:20', 'max:500', 'regex:/^\\S+$/'],
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.Metrics, Capability.Dashboards];
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const address = GrafanaClient.normalise(credentials.url ?? null);
        if (address === null) {
            throw new IntegrationFailed(Provider.t('That isn’t a Grafana address. Use the https:// address you open Grafana at.'), IntegrationFailed.INVALID, null, 'url');
        }
        const client = new GrafanaClient(address, String(credentials.token ?? ''));

        const health = await client.get('health');
        const version = health.version ?? null;
        if (typeof version !== 'string' || version === '') {
            throw new IntegrationFailed(Provider.t('That address answered, but not the way Grafana does. Check it’s your Grafana’s address.'), IntegrationFailed.INVALID, null, 'url');
        }
        const org = await client.get('org');
        const name = typeof org.name === 'string' && org.name !== '' ? org.name : Provider.t('Main Org.');
        const host = PinnedAddress.host(address);

        return new ConnectedAccount(
            GrafanaClient.cloud(address) ? host : Provider.t(':org on :host', { org: name, host }),
            { org: name, version, cloud: GrafanaClient.cloud(address), address },
            { url: address },
        );
    }

    override async summary(integration: Integration): Promise<string> {
        return Provider.t(':org on :host', { org: String(((integration.meta ?? {}) as Row).org ?? ''), host: PinnedAddress.host(GrafanaDashboards.address(integration)) });
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const meta = (integration.meta ?? {}) as Row;

        return [
            { label: Provider.t('Address'), value: PinnedAddress.host(GrafanaDashboards.address(integration)) },
            { label: Provider.t('Organization'), value: String(meta.org ?? '') },
            { label: Provider.t('Version'), value: String(meta.version ?? '') },
        ];
    }

    override async usage(integration: Integration): Promise<string[]> {
        const out: string[] = [];
        const push = GrafanaPush.of(integration);
        if (push === null) {
            out.push(Provider.t('ServerOS doesn’t send it metrics. Send them to Grafana Cloud, or let your Prometheus scrape them, from this page.'));
        } else if (push.failing) {
            out.push(Provider.t('Sending metrics to :host stopped: :error', { host: PinnedAddress.host(push.endpoint), error: String(push.error ?? '') }));
        } else if (push.lastAt !== null) {
            out.push(
                Provider.t('ServerOS sends :count metrics to :host every minute, last :when.', {
                    count: push.lastCount ?? 0,
                    host: PinnedAddress.host(push.endpoint),
                    when: Carbon.parse(push.lastAt).diffForHumans(),
                }),
            );
        } else {
            out.push(Provider.t('ServerOS sends metrics to :host every minute.', { host: PinnedAddress.host(push.endpoint) }));
        }
        const tokens = (await this.tokens(integration)).length;
        if (tokens > 0) {
            out.push(tokens === 1 ? Provider.t('1 metrics token lets a Prometheus scrape ServerOS.') : Provider.t(':count metrics tokens let a Prometheus scrape ServerOS.', { count: tokens }));
        }
        const dashboard = integration.setting('dashboard');
        if (isRow(dashboard)) {
            const source = isRow(dashboard.datasource) ? dashboard.datasource : {};
            out.push(
                Provider.t('The dashboard of this workspace reads :source, updated :when.', {
                    source: String(source.name ?? ''),
                    when: Carbon.parse(String(dashboard.at ?? now().toIso8601String())).diffForHumans(),
                }),
            );
        }

        return out;
    }

    override async dependents(integration: Integration): Promise<string[]> {
        const out: string[] = [];
        if (GrafanaPush.of(integration) !== null) out.push(Provider.t('ServerOS stops sending metrics, so the dashboard stops getting new data from it.'));
        const tokens = (await this.tokens(integration)).length;
        if (tokens > 0) {
            out.push(
                tokens === 1
                    ? Provider.t('The metrics token made here is revoked, so Prometheus can’t scrape ServerOS with it.')
                    : Provider.t('The :count metrics tokens made here are revoked, so Prometheus can’t scrape ServerOS with them.', { count: tokens }),
            );
        }

        return out;
    }

    override async disconnect(integration: Integration): Promise<string | null> {
        const tokens = await this.tokens(integration);
        for (const token of tokens) await token.revoke();
        const dashboard = isRow(integration.setting('dashboard'));

        if (tokens.length > 0) {
            return Provider.t('Disconnected :name and revoked its metrics tokens.', { name: integration.label }) + (dashboard ? ' ' + Provider.t('The dashboard stays in Grafana.') : '');
        }

        return dashboard ? Provider.t('Disconnected :name. The dashboard stays in Grafana.', { name: integration.label }) : null;
    }

    async tokens(integration: Integration): Promise<McpToken[]> {
        return MetricsTokens.active((await integration.related<Workspace>('workspace'))!, ids(integration.setting('tokens', [])));
    }

    async accountPage(integration: Integration): Promise<Row> {
        const address = GrafanaDashboards.address(integration);
        let error: string | null = null;
        let sources: Awaited<ReturnType<GrafanaDashboards['dataSources']>> = [];
        try {
            sources = await GrafanaDashboards.make().dataSources(integration);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            error = e.message;
        }

        const dashboard = integration.setting('dashboard');
        const push = GrafanaPush.of(integration);
        const appUrl = String(config('app.url') ?? '');
        const parts = parseUrl(appUrl);
        const scheme = parts?.scheme || 'https';
        const host = (parts?.host ?? '') + (parts?.port ? ':' + parts.port : '');
        const path = (parts?.path ?? '').replace(/\/+$/, '') + '/api/metrics';

        return {
            address,
            cloud: GrafanaClient.cloud(address),
            dataSources: sources,
            dataSourcesError: error,
            suggestedUid: GrafanaClient.cloud(address) ? 'grafanacloud-prom' : null,
            dashboard: isRow(dashboard)
                ? {
                      href: address + String(dashboard.url ?? ''),
                      version: Math.trunc(Number(dashboard.version ?? 1)) || 0,
                      at: String(dashboard.at ?? ''),
                      datasource: dashboard.datasource ?? null,
                  }
                : null,
            push:
                push === null
                    ? null
                    : { endpoint: push.endpoint, instance: push.instance, lastAt: push.lastAt, lastCount: push.lastCount, error: push.error, failing: push.failing },
            scrape: {
                url: route('metrics'),
                perMinute: PER_MINUTE,
                config: [
                    'scrape_configs:',
                    '  - job_name: serveros',
                    `    scheme: ${scheme}`,
                    `    metrics_path: ${path}`,
                    '    scrape_interval: 60s',
                    '    authorization:',
                    '      type: Bearer',
                    '      credentials: ' + MetricsTokens.PREFIX + '…',
                    '    static_configs:',
                    `      - targets: ['${host}']`,
                ].join('\n'),
                tokens: (await this.tokens(integration)).map((token) => ({
                    id: token.id,
                    name: token.name,
                    prefix: token.token_prefix,
                    lastUsedAt: token.last_used_at?.toIso8601String() ?? null,
                    createdAt: token.created_at?.toIso8601String() ?? null,
                })),
            },
            series: WorkspaceMetrics.names(),
        };
    }
}
