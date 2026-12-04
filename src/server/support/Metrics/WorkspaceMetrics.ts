/**
 * App\Support\Metrics\WorkspaceMetrics (app/Support/Metrics/WorkspaceMetrics.php): a
 * workspace's machines, services and monitors as metrics, as the Prometheus text format
 * (MetricsController) and OTLP (GrafanaPush).
 *
 * PHP tells ints from floats (`asInt` / `asDouble`, `6F` formatting); a point here carries
 * `float: true` where PHP's value is a float (load averages, monitor response seconds).
 */
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import type { Monitor } from '@/server/models/Monitor';
import type { Workspace } from '@/server/models/Workspace';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';

export interface Point {
    labels: Record<string, string>;
    value: number;
    float?: boolean;
}

export interface Series {
    name: string;
    help: string;
    unit: string;
    points: Point[];
}

const SERIES: Record<string, [string, string]> = {
    serveros_machine_up: ['1 when the machine is reporting to ServerOS, 0 when it stopped.', ''],
    serveros_machine_cpu_percent: ['CPU in use, as a percentage of all cores.', '%'],
    serveros_machine_cpu_cores: ['CPU cores.', ''],
    serveros_machine_memory_used_bytes: ['Memory in use.', 'By'],
    serveros_machine_memory_total_bytes: ['Memory installed.', 'By'],
    serveros_machine_disk_used_percent: ['How full the fullest disk is.', '%'],
    serveros_machine_disk_used_bytes: ['Space used on each disk.', 'By'],
    serveros_machine_disk_total_bytes: ['Size of each disk.', 'By'],
    serveros_machine_load1: ['Load average over 1 minute.', ''],
    serveros_machine_load5: ['Load average over 5 minutes.', ''],
    serveros_machine_load15: ['Load average over 15 minutes.', ''],
    serveros_machine_network_receive_bytes_per_second: ['Bytes received per second over the last minute.', 'By/s'],
    serveros_machine_network_transmit_bytes_per_second: ['Bytes sent per second over the last minute.', 'By/s'],
    serveros_machine_processes: ['Processes running.', ''],
    serveros_machine_uptime_seconds: ['Seconds since the machine booted.', 's'],
    serveros_service_up: ['1 when the service is running, 0 when it isn’t.', ''],
    serveros_monitor_up: ['1 when the monitor’s last check passed, 0 when it failed.', ''],
    serveros_monitor_response_seconds: ['How long the monitor’s last check took.', 's'],
};

const isNumeric = (value: unknown): boolean =>
    (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && /^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?[ \t\n\r\v\f]*$/.test(value));

export class WorkspaceMetrics {
    static readonly KEY = 'App\\Support\\Metrics\\WorkspaceMetrics';

    async collect(workspace: Workspace): Promise<Series[]> {
        const points: Record<string, Point[]> = Object.fromEntries(Object.keys(SERIES).map((name) => [name, []]));
        const add = (name: string, labels: Record<string, string>, value: number | null | undefined, float = false) => {
            if (value !== null && value !== undefined) points[name].push(float ? { labels, value, float: true } : { labels, value });
        };
        const base = { workspace: workspace.slug };

        const machines = await workspace.machines().whereNotNull('uid').orderBy('name').get();
        for (const machine of machines as Machine[]) {
            const labels = { ...base, machine: machine.name, machine_id: String(machine.id) };
            const online = machine.isOnline();
            add('serveros_machine_up', labels, online ? 1 : 0);
            if (!online) continue;
            const facts = (machine.facts !== null && typeof machine.facts === 'object' ? machine.facts : {}) as Record<string, unknown>;
            add('serveros_machine_cpu_percent', labels, machine.cpu_percent);
            add('serveros_machine_cpu_cores', labels, isNumeric(facts.cpu_cores) ? Math.trunc(Number(facts.cpu_cores)) : null);
            add('serveros_machine_memory_used_bytes', labels, machine.memory_used_mb == null ? null : machine.memory_used_mb * 1024 * 1024);
            add('serveros_machine_memory_total_bytes', labels, isNumeric(facts.memory_bytes) ? Math.trunc(Number(facts.memory_bytes)) : null);
            add('serveros_machine_disk_used_percent', labels, machine.fullestDisk());
            for (const disk of machine.volumes()) {
                add('serveros_machine_disk_used_bytes', { ...labels, mount: disk.mount }, disk.used);
                add('serveros_machine_disk_total_bytes', { ...labels, mount: disk.mount }, disk.total);
            }
            add('serveros_machine_load1', labels, machine.load_1, true);
            add('serveros_machine_load5', labels, machine.load_5, true);
            add('serveros_machine_load15', labels, machine.load_15, true);
            add('serveros_machine_network_receive_bytes_per_second', labels, machine.net_rx_rate);
            add('serveros_machine_network_transmit_bytes_per_second', labels, machine.net_tx_rate);
            add('serveros_machine_processes', labels, machine.processes);
            add('serveros_machine_uptime_seconds', labels, isNumeric(facts.boot_ts) ? Math.max(0, now().getTimestamp() - Math.trunc(Number(facts.boot_ts))) : null);

            const seen = new Set<string>();
            const inventory = (machine.inventory ?? null) as { services?: unknown } | null;
            const services = Array.isArray(inventory?.services) ? inventory.services : inventory?.services && typeof inventory.services === 'object' ? Object.values(inventory.services) : [];
            for (const service of services as Record<string, unknown>[]) {
                if (service === null || typeof service !== 'object' || typeof service.key !== 'string' || !/^(docker|systemd):/.test(service.key) || ServiceLabels.isHidden(machine, service)) continue;
                const identity = ServiceLabels.identity(service);
                if (seen.has(identity)) continue;
                seen.add(identity);
                add(
                    'serveros_service_up',
                    {
                        ...labels,
                        service:
                            ServiceLabels.for(machine, service) ??
                            AppReleases.parse(typeof service.name === 'string' ? service.name : null)?.app ??
                            String(service.name ?? service.key).replace(/^\/+/, ''),
                        service_id: identity,
                        kind: service.key.startsWith('docker:') ? 'container' : 'systemd',
                    },
                    service.status === 'running' ? 1 : 0,
                );
            }
        }

        for (const monitor of (await workspace.monitors().where('paused', false).orderBy('name').get()) as Monitor[]) {
            if (monitor.status !== 'up' && monitor.status !== 'down') continue;
            const labels = { ...base, monitor: monitor.name, monitor_id: String(monitor.id), type: monitor.type, target: monitor.target() };
            add('serveros_monitor_up', labels, monitor.status === 'up' ? 1 : 0);
            add('serveros_monitor_response_seconds', labels, monitor.last_response_ms == null ? null : Math.round((monitor.last_response_ms / 1000) * 1000) / 1000, true);
        }

        const series: Series[] = [];
        for (const [name, [help, unit]] of Object.entries(SERIES)) {
            if (points[name].length > 0) series.push({ name, help, unit, points: points[name] });
        }

        return series;
    }

    static names(): string[] {
        return Object.keys(SERIES);
    }

    static prometheus(series: Series[]): string {
        let out = '';
        for (const one of series) {
            out += `# HELP ${one.name} ${one.help.replace(/\\/g, '\\\\').replace(/\n/g, '\\n')}\n`;
            out += `# TYPE ${one.name} gauge\n`;
            for (const point of one.points) {
                const labels = Object.entries(point.labels).map(([key, value]) => `${key}="${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`);
                out += `${one.name}{${labels.join(',')}} ${WorkspaceMetrics.number(point)}\n`;
            }
        }

        return out;
    }

    static otlp(workspace: Workspace, series: Series[], at: number): Record<string, unknown> {
        const attribute = (key: string, value: string) => ({ key, value: { stringValue: value } });
        const time = `${at}000000000`;
        let host = '';
        try {
            host = new URL(String(config('app.url') ?? '')).hostname;
        } catch {
            host = '';
        }

        return {
            resourceMetrics: [
                {
                    resource: { attributes: [attribute('service.name', 'serveros'), attribute('service.namespace', workspace.slug), attribute('service.instance.id', host)] },
                    scopeMetrics: [
                        {
                            scope: { name: 'serveros', version: '1' },
                            metrics: series.map((one) => ({
                                name: one.name,
                                description: one.help,
                                unit: one.unit,
                                gauge: {
                                    dataPoints: one.points.map((point) => ({
                                        attributes: Object.keys(point.labels).map((key) => attribute(key, point.labels[key])),
                                        timeUnixNano: time,
                                        ...(WorkspaceMetrics.isInt(point) ? { asInt: String(point.value) } : { asDouble: point.value }),
                                    })),
                                },
                            })),
                        },
                    ],
                },
            ],
        };
    }

    static count(series: Series[]): number {
        return series.reduce((total, one) => total + one.points.length, 0);
    }

    private static isInt(point: Point): boolean {
        return !point.float && Number.isInteger(point.value);
    }

    private static number(point: Point): string {
        if (WorkspaceMetrics.isInt(point)) return String(point.value);
        const fixed = point.value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');

        return fixed === '' || fixed === '-0' ? '0' : fixed;
    }
}
