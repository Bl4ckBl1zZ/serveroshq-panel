/**
 * App\Support\Integrations\PagerDuty\PagerDutyProvider: pages whoever is on call
 * through an Events API v2 integration key, and resolves the page when it's fixed.
 */
import { transChoice } from '@/server/laravel/translator';
import type { Integration } from '@/server/models/Integration';
import type { IntegrationEvent } from '@/server/models/IntegrationEvent';
import { IntegrationIncident } from '@/server/models/IntegrationIncident';
import { Capability } from '../Capability';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import { Problem } from '../Incidents/Problem';
import type { RoutesIncidents } from '../Incidents/RoutesIncidents';
import { IntegrationFailed } from '../IntegrationFailed';
import { mbSubstr, truthy } from '../php';
import { Provider, type ProviderContract } from '../Provider';
import { PagerDutyClient } from './PagerDutyClient';

export interface PagerDutySettings {
    monitors: string;
    monitor_ids: number[];
    machines: boolean;
    cves: boolean;
}

export class PagerDutyProvider extends Provider implements RoutesIncidents {
    static readonly KEY_PATTERN = '/^[A-Za-z0-9]{32}$/';

    static readonly MONITORS = ['all', 'some', 'none'];

    override readonly contracts: readonly ProviderContract[] = ['RoutesIncidents'];

    key(): string {
        return 'pagerduty';
    }

    name(): string {
        return 'PagerDuty';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'routing_key',
                label: Provider.t('Integration key'),
                help: Provider.t('In PagerDuty, open the service, then Integrations › Add an integration › Events API v2, and copy its Integration Key. Name it after the service so you know where pages go.'),
                link: 'https://support.pagerduty.com/main/docs/services-and-integrations#add-integrations-to-an-existing-service',
                linkLabel: Provider.t('How to add one'),
                placeholder: Provider.t('32 letters and numbers'),
                rules: ['required', 'string', 'regex:' + PagerDutyProvider.KEY_PATTERN],
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.Pages];
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        if (!/^[A-Za-z0-9]{32}$/.test(credentials.routing_key ?? '')) {
            throw new IntegrationFailed(Provider.t('That isn’t an Events API v2 integration key. It’s 32 letters and numbers.'), IntegrationFailed.CREDENTIALS);
        }
        return new ConnectedAccount('PagerDuty', { checked: 'format' });
    }

    override async summary(integration: Integration): Promise<string> {
        const pages = this.pages(integration);
        return pages.length === 0 ? Provider.t('Pages nothing yet') : Provider.t('Pages for :list', { list: pages.join(', ') });
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const open = await integration.incidents().whereNotNull('open_key').count();
        return [{ label: Provider.t('Open alerts'), value: String(open) }];
    }

    private pages(integration: Integration): string[] {
        const s = this.current(integration);
        const out: string[] = [];
        if (s.monitors === 'all') out.push(Provider.t('monitors'));
        else if (s.monitors === 'some') out.push(Provider.t('some monitors'));
        if (s.machines) out.push(Provider.t('offline machines'));
        if (s.cves) out.push(Provider.t('exploited CVEs'));
        return out;
    }

    current(integration: Integration): PagerDutySettings {
        const monitors = integration.setting('monitors', 'all');
        const ids = integration.setting('monitor_ids', []);
        return {
            monitors: typeof monitors === 'string' && PagerDutyProvider.MONITORS.includes(monitors) ? monitors : 'all',
            monitor_ids: (Array.isArray(ids) ? ids : ids !== null && typeof ids === 'object' ? Object.values(ids) : [ids]).map((v) => Math.trunc(Number(v)) || 0),
            machines: truthy(integration.setting('machines', true)),
            cves: truthy(integration.setting('cves', true)),
        };
    }

    wants(integration: Integration, problem: Problem): boolean {
        const s = this.current(integration);
        switch (problem.kind) {
            case Problem.MONITOR:
                return s.monitors === 'all' || (s.monitors === 'some' && problem.monitorId !== null && s.monitor_ids.includes(problem.monitorId));
            case Problem.MACHINE:
                return s.machines;
            case Problem.CVE:
                return s.cves && problem.critical && problem.exploited;
            default:
                return false;
        }
    }

    settingsRules(_integration: Integration): Record<string, string[]> {
        return {
            monitors: ['required', 'string', 'in:' + PagerDutyProvider.MONITORS.join(',')],
            monitor_ids: ['array', 'max:500'],
            'monitor_ids.*': ['integer'],
            machines: ['required', 'boolean'],
            cves: ['required', 'boolean'],
        };
    }

    async settings(integration: Integration, data: Record<string, unknown>): Promise<Record<string, unknown>> {
        const workspace = await integration.related<import('@/server/models/Workspace').Workspace>('workspace');
        const wanted = Array.isArray(data.monitor_ids) ? data.monitor_ids.map((v) => Math.trunc(Number(v)) || 0) : [];
        const ids = (await workspace.monitors().whereIn('id', wanted).orderBy('id').pluck<number>('id')).map((id) => Number(id));

        return {
            monitors: data.monitors === 'some' && ids.length === 0 ? 'none' : String(data.monitors),
            monitor_ids: data.monitors === 'some' ? ids : [],
            machines: truthy(data.machines),
            cves: truthy(data.cves),
        };
    }

    async settingsProps(integration: Integration): Promise<Record<string, unknown>> {
        const workspace = await integration.related<import('@/server/models/Workspace').Workspace>('workspace');
        const monitors = await workspace.monitors().orderBy('name').get();
        return {
            ...this.current(integration),
            monitorOptions: monitors.map((m) => ({ id: m.id, name: m.name, status: m.status })),
        };
    }

    async deliver(integration: Integration, event: IntegrationEvent): Promise<Record<string, unknown>> {
        const client = new PagerDutyClient();
        const key = integration.credential('routing_key');
        const workspace = await integration.related<import('@/server/models/Workspace').Workspace>('workspace');

        if (event.action === 'test') {
            const dedup = 'serveros-test-' + integration.id + '-' + event.id;
            await client.enqueue({
                routing_key: key,
                event_action: 'trigger',
                dedup_key: dedup,
                payload: {
                    summary: 'Test from ServerOS: pages for ' + workspace.name + ' will arrive here',
                    source: 'ServerOS',
                    severity: 'info',
                },
                client: 'ServerOS',
                client_url: workspace.url('/integrations/' + integration.id),
            });
            await client.enqueue({ routing_key: key, event_action: 'resolve', dedup_key: dedup });

            return { dedup };
        }

        const incident = await event.related<IntegrationIncident | null>('incident');
        const dedup = String(incident !== null ? 'serveros:' + integration.workspace_id + ':' + incident.key : (event.input('dedup') ?? ''));

        if (event.action === 'resolve') {
            await client.enqueue({ routing_key: key, event_action: 'resolve', dedup_key: dedup });
            return { dedup };
        }

        if (!['open', 'update'].includes(event.action)) return { skipped: true };

        const p = (event.payload ?? {}) as Record<string, unknown>;
        const url = String(p.url ?? workspace.url('/'));
        const source = mbSubstr(String(p.source ?? 'ServerOS'), 0, 255);
        const kind = p.kind ?? null;
        const payload: Record<string, unknown> = {
            summary: mbSubstr(String(p.title ?? event.subject), 0, 1024),
            source: truthy(source) ? source : 'ServerOS',
            severity: truthy(p.critical ?? true) ? 'critical' : 'error',
            timestamp: p.since ?? null,
            component: kind === Problem.MONITOR ? 'monitor' : kind === Problem.MACHINE ? 'machine' : 'security',
            group: String(p.workspace ?? workspace.name),
            class: String(p.kind ?? 'problem'),
            custom_details: { details: Array.isArray(p.lines) ? p.lines : p.lines !== null && typeof p.lines === 'object' ? Object.values(p.lines) : p.lines === undefined || p.lines === null ? [] : [p.lines], workspace: p.workspace ?? null },
        };
        await client.enqueue({
            routing_key: key,
            event_action: 'trigger',
            dedup_key: dedup,
            payload: Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== null && v !== undefined)),
            links: [{ href: url, text: 'Open in ServerOS' }],
            client: 'ServerOS',
            client_url: url,
        });

        return { dedup };
    }

    override async disconnect(integration: Integration): Promise<string | null> {
        const open = await integration.incidents().whereNotNull('open_key').get();
        let resolved = 0;
        for (const incident of open) {
            try {
                await new PagerDutyClient().enqueue({ routing_key: integration.credential('routing_key'), event_action: 'resolve', dedup_key: 'serveros:' + integration.workspace_id + ':' + incident.key });
                resolved++;
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
            }
        }

        return resolved === 0
            ? null
            : transChoice('Disconnected :name and resolved its open alert in PagerDuty.|Disconnected :name and resolved its :count open alerts in PagerDuty.', resolved, { name: integration.label, count: resolved });
    }

    eventLabel(event: IntegrationEvent): string {
        switch (event.action) {
            case 'open':
                return Provider.t('Triggered');
            case 'update':
                return Provider.t('Updated');
            case 'resolve':
                return Provider.t('Resolved');
            case 'test':
                return Provider.t('Test event');
            default:
                return Provider.t('Sent');
        }
    }
}
