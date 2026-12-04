/**
 * App\Support\Integrations\Grafana\GrafanaDashboards: the workspace's dashboard in Grafana,
 * made and updated through POST /api/dashboards/db with a uid of its own, so updating it
 * replaces the same dashboard. Its panels read a "datasource" variable of type prometheus,
 * so it works with any Prometheus data source that has the ServerOS series; the one picked
 * here is its default.
 */
import { createHash } from 'node:crypto';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { __ } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import type { Integration } from '@/server/models/Integration';
import type { Workspace } from '@/server/models/Workspace';
import { GrafanaClient } from './GrafanaClient';

type Row = Record<string, unknown>;

export interface DataSource {
    uid: string;
    name: string;
    isDefault: boolean;
    cloud: boolean;
}

const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);

function t(text: string, replace: Record<string, string | number> = {}): string {
    return __(text, replace);
}

/** PHP's `[a, b, c] <=> [x, y, z]` on booleans and strings. */
function compare(a: (boolean | string)[], b: (boolean | string)[]): number {
    for (let i = 0; i < a.length; i++) {
        const x = typeof a[i] === 'boolean' ? Number(a[i]) : a[i];
        const y = typeof b[i] === 'boolean' ? Number(b[i]) : b[i];
        if (x < y) return -1;
        if (x > y) return 1;
    }

    return 0;
}

export class GrafanaDashboards {
    static readonly phpClass = 'App\\Support\\Integrations\\Grafana\\GrafanaDashboards';

    static make(): GrafanaDashboards {
        return app.bound(GrafanaDashboards.phpClass) ? app.make<GrafanaDashboards>(GrafanaDashboards.phpClass) : new GrafanaDashboards();
    }

    static client(integration: Integration): GrafanaClient {
        return new GrafanaClient(GrafanaDashboards.address(integration), integration.credential('token'));
    }

    static address(integration: Integration): string {
        return GrafanaClient.normalise(integration.credential('url')) ?? '';
    }

    /** The Prometheus data sources the token can see. @throws IntegrationFailed */
    async dataSources(integration: Integration): Promise<DataSource[]> {
        const sources: DataSource[] = [];
        for (const source of Object.values(await GrafanaDashboards.client(integration).get('datasources'))) {
            if (!isRow(source) || source.type !== 'prometheus' || typeof source.uid !== 'string') continue;
            const name = String(source.name ?? source.uid);
            sources.push({
                uid: source.uid,
                name,
                isDefault: Boolean(source.isDefault ?? false),
                cloud: source.uid.startsWith('grafanacloud-') || String(source.name ?? '').startsWith('grafanacloud-'),
            });
        }
        sources.sort((a, b) => compare([!a.cloud, !a.isDefault, a.name], [!b.cloud, !b.isDefault, b.name]));

        return sources;
    }

    static uid(workspace: Workspace): string {
        return 'serveros-' + createHash('sha256').update(String(config('app.url') ?? '') + '|' + workspace.id).digest('hex').slice(0, 24);
    }

    /** Makes the dashboard, or replaces it with the current one. @throws IntegrationFailed */
    async save(integration: Integration, source: { uid: string; name: string }): Promise<{ uid: string; url: string; version: number }> {
        const workspace = (await integration.related<Workspace>('workspace'))!;
        const had = integration.setting('dashboard');
        const saved = await GrafanaDashboards.client(integration).post('dashboards/db', {
            dashboard: { ...GrafanaDashboards.build(workspace, source), id: null },
            overwrite: true,
            message: 'Updated by ServerOS',
        });
        const uid = typeof saved.uid === 'string' ? saved.uid : GrafanaDashboards.uid(workspace);
        const url = typeof saved.url === 'string' ? saved.url : '/d/' + uid;
        const dashboard = { uid, url, version: Math.trunc(Number(saved.version ?? 1)) || 0 };

        await integration
            .forceFill({
                settings: {
                    ...((integration.settings ?? {}) as Row),
                    dashboard: { ...dashboard, datasource: { uid: source.uid, name: source.name }, at: now().toIso8601String() },
                },
            })
            .save();
        await Activity.record(workspace, isRow(had) || Array.isArray(had) ? 'integration.grafana_dashboard_update' : 'integration.grafana_dashboard', integration.label, null, null, {
            datasource: source.name,
        });

        return dashboard;
    }

    static build(workspace: Workspace, source: { uid: string; name: string }): Row {
        const ds = { type: 'prometheus', uid: '${datasource}' };
        const all = 'workspace="' + workspace.slug + '"';
        const sel = '{' + all + ',machine=~"$machine"}';
        let id = 0;
        const target = (expr: string, legend: string, i = 0, extra: Row = {}): Row => ({ datasource: ds, refId: String.fromCharCode(65 + i), expr, legendFormat: legend, ...extra });
        const grid = (x: number, y: number, w: number, h: number): Row => ({ x, y, w, h });
        const series = (title: string, targets: Row[], unit: string, pos: Row, defaults: Row = {}): Row => ({
            id: ++id,
            type: 'timeseries',
            title,
            datasource: ds,
            gridPos: pos,
            fieldConfig: { defaults: { unit, min: 0, custom: { lineWidth: 1, fillOpacity: 8, showPoints: 'never', spanNulls: false }, ...defaults }, overrides: [] },
            options: { legend: { displayMode: 'list', placement: 'bottom', showLegend: true }, tooltip: { mode: 'multi', sort: 'desc' } },
            targets,
        });
        const stat = (title: string, expr: string, pos: Row, steps: Row[], legend = '', unit = 'none'): Row => ({
            id: ++id,
            type: 'stat',
            title,
            datasource: ds,
            gridPos: pos,
            fieldConfig: { defaults: { unit, thresholds: { mode: 'absolute', steps } }, overrides: [] },
            options: { reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false }, colorMode: 'value', graphMode: 'none', textMode: 'auto', justifyMode: 'auto' },
            targets: [target(expr, legend, 0, { instant: true })],
        });
        const good = [{ color: 'green', value: null }];
        const badAbove = [
            { color: 'green', value: null },
            { color: 'red', value: 1 },
        ];
        const upDown = {
            mappings: [
                {
                    type: 'value',
                    options: { '0': { text: 'Down', color: 'red', index: 0 }, '1': { text: 'Up', color: 'green', index: 1 } },
                },
            ],
            max: 1,
        };

        const panels = [
            stat('Machines reporting', `sum(serveros_machine_up{${all}}) or vector(0)`, grid(0, 0, 6, 4), good),
            stat('Machines not reporting', `count(serveros_machine_up{${all}} == 0) or vector(0)`, grid(6, 0, 6, 4), badAbove),
            stat('Services not running', `count(serveros_service_up{${all}} == 0) or vector(0)`, grid(12, 0, 6, 4), badAbove),
            stat('Monitors down', `count(serveros_monitor_up{${all}} == 0) or vector(0)`, grid(18, 0, 6, 4), badAbove),
            series('CPU', [target(`serveros_machine_cpu_percent${sel}`, '{{machine}}')], 'percent', grid(0, 4, 12, 8), { max: 100 }),
            series('Memory', [target(`100 * serveros_machine_memory_used_bytes${sel} / serveros_machine_memory_total_bytes${sel}`, '{{machine}}')], 'percent', grid(12, 4, 12, 8), { max: 100 }),
            series('Fullest disk', [target(`serveros_machine_disk_used_percent${sel}`, '{{machine}}')], 'percent', grid(0, 12, 12, 8), { max: 100 }),
            series('Load (1 minute)', [target(`serveros_machine_load1${sel}`, '{{machine}}')], 'none', grid(12, 12, 12, 8)),
            series(
                'Network',
                [target(`serveros_machine_network_receive_bytes_per_second${sel}`, '{{machine}} in'), target(`serveros_machine_network_transmit_bytes_per_second${sel}`, '{{machine}} out', 1)],
                'Bps',
                grid(0, 20, 12, 8),
            ),
            series('Processes', [target(`serveros_machine_processes${sel}`, '{{machine}}')], 'none', grid(12, 20, 12, 8)),
            stat('Uptime', `serveros_machine_uptime_seconds${sel}`, grid(0, 28, 12, 6), good, '{{machine}}', 's'),
            series('Monitor response time', [target(`serveros_monitor_response_seconds{${all}}`, '{{monitor}}')], 's', grid(12, 28, 12, 6)),
            {
                id: ++id,
                type: 'state-timeline',
                title: 'Monitors',
                datasource: ds,
                gridPos: grid(0, 34, 12, 8),
                fieldConfig: {
                    defaults: {
                        ...upDown,
                        thresholds: {
                            mode: 'absolute',
                            steps: [
                                { color: 'red', value: null },
                                { color: 'green', value: 1 },
                            ],
                        },
                    },
                    overrides: [],
                },
                options: { showValue: 'never', mergeValues: true, alignValue: 'left', rowHeight: 0.9, legend: { showLegend: false, displayMode: 'list', placement: 'bottom' } },
                targets: [target(`serveros_monitor_up{${all}}`, '{{monitor}}')],
            },
            {
                id: ++id,
                type: 'table',
                title: 'Services not running',
                datasource: ds,
                gridPos: grid(12, 34, 12, 8),
                fieldConfig: { defaults: [], overrides: [] },
                options: { showHeader: true, cellHeight: 'sm' },
                targets: [target(`serveros_service_up${sel} == 0`, '', 0, { instant: true, format: 'table' })],
                transformations: [
                    {
                        id: 'organize',
                        options: {
                            excludeByName: { Time: true, Value: true, __name__: true, job: true, instance: true, workspace: true, machine_id: true, service_id: true },
                            indexByName: { machine: 0, service: 1, kind: 2 },
                            renameByName: { machine: 'Machine', service: 'Service', kind: 'Kind' },
                        },
                    },
                ],
            },
        ];

        const machines = 'label_values(serveros_machine_up{' + all + '}, machine)';

        return {
            uid: GrafanaDashboards.uid(workspace),
            title: t('ServerOS: :workspace', { workspace: workspace.name }),
            description: t('Machines, services and monitors in :workspace. Made by ServerOS: changes made here are replaced when it’s updated from ServerOS.', { workspace: workspace.name }),
            tags: ['serveros'],
            timezone: 'browser',
            editable: true,
            refresh: '1m',
            schemaVersion: 39,
            time: { from: 'now-6h', to: 'now' },
            links: [
                {
                    title: t('Open in ServerOS'),
                    type: 'link',
                    url: workspace.url('/machines'),
                    targetBlank: true,
                    icon: 'external link',
                    tooltip: '',
                    tags: [],
                    asDropdown: false,
                    includeVars: false,
                    keepTime: false,
                },
            ],
            templating: {
                list: [
                    {
                        name: 'datasource',
                        label: t('Data source'),
                        type: 'datasource',
                        query: 'prometheus',
                        current: { text: source.name, value: source.uid },
                        hide: 0,
                        refresh: 1,
                        regex: '',
                        options: [],
                    },
                    {
                        name: 'machine',
                        label: t('Machine'),
                        type: 'query',
                        datasource: ds,
                        definition: machines,
                        query: { query: machines, refId: 'Machines', qryType: 1 },
                        multi: true,
                        includeAll: true,
                        current: { text: 'All', value: '$__all' },
                        refresh: 2,
                        sort: 1,
                        hide: 0,
                        options: [],
                    },
                ],
            },
            panels,
        };
    }
}
