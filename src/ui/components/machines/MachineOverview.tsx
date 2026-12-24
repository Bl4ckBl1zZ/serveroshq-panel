/** resources/js/components/machines/MachineOverview.vue */
import SideRail from '@/ui/components/workspace/SideRail';
import { Check } from 'lucide-react';
import { Fragment } from 'react';
import type { ReactNode } from 'react';
import type { HeldBack, MayRestart, ScheduledInstall, UpdateService } from '@/ui/lib/updateRestarts';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashTray from '@/ui/components/dash/DashTray';
import GaugeDial from '@/ui/components/dash/GaugeDial';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import type { MachineCloudServer } from '@/ui/components/integrations/integrations';
import OperationSteps from '@/ui/components/integrations/OperationSteps';
import type { MachineTailnet } from '@/ui/components/integrations/tailscale';
import { operationActive } from '@/ui/components/integrations/useOperation';
import DiskUsagePanel from '@/ui/components/machines/DiskUsagePanel';
import DockerPanel from '@/ui/components/machines/DockerPanel';
import DotRidge from '@/ui/components/machines/DotRidge';
import MachineGlobe from '@/ui/components/machines/MachineGlobe';
import { bytesLabel, memoryOf, privateAddress, rateParts, sizeName, sizePair, systemName, uptimeLabel } from '@/ui/components/machines/machineFormat';
import type { Machine } from '@/ui/components/machines/machines';
import { placeOf } from '@/ui/components/machines/regions';
import type { ServerAction } from '@/ui/components/machines/server/MachineServerActions';
import TailnetSummary from '@/ui/components/machines/TailnetSummary';
import UsageRing from '@/ui/components/machines/UsageRing';
import VolumeBars from '@/ui/components/machines/VolumeBars';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link, router } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import workspaceRoutes from '@/ui/routes/workspace';
import activityRoutes from '@/ui/routes/workspace/activity';
import integrationRoutes from '@/ui/routes/workspace/integrations';
import logsRoutes from '@/ui/routes/workspace/logs';
import projectsRoutes from '@/ui/routes/workspace/projects';

export type UsagePoint = {
    ts: number;
    cpu: number | null;
    cpuMax: number | null;
    mem: number | null;
    memMax: number | null;
    disk: number | null;
};

export type BackupRun = {
    id: number;
    serviceName: string;
    state: string;
    bytes: number | null;
    destination: string | null;
    trigger: string;
    error: string | null;
    createdAt: string | null;
    finishedAt: string | null;
};

export type MachineOverviewData = {
    projects: number;
    updates: {
        count: number;
        security: number;
        checkedAt: string | null;
        rebootRequired: boolean;
        packages: {
            name: string;
            from: string | null;
            to: string | null;
            security: boolean;
            archs?: string[];
            services?: UpdateService[] | null;
        }[];
        restartsKnown?: boolean;
        mayRestart?: MayRestart[];
        protected?: string[];
        heldBack?: HeldBack[];
        scheduled?: ScheduledInstall[];
    };
    backup: { schedule: string; destination: string | null };
    backups: BackupRun[];
};

export type MachineLive = {
    cpu: number | null;
    memoryMb: number | null;
    load: [number, number, number] | null;
    processes: number | null;
    networkIn: number | null;
    networkOut: number | null;
    at: string | null;
    last: { at: string; cpu: number | null; memoryMb: number | null } | null;
};

export type MachineTraffic = {
    received: number;
    sent: number;
    since: string | null;
};

type Metric = 'cpu' | 'mem' | 'disk';

type Props = {
    machine: Machine;
    workspaceSlug: string;
    live: MachineLive | null;
    traffic: MachineTraffic | null;
    day: UsagePoint[];
    history?: UsagePoint[];
    range: string;
    loadingRange: boolean;
    overview: MachineOverviewData;
    services: number;
    canManage: boolean;
    online: boolean;
    cloudServer?: MachineCloudServer | null;
    tailnet?: MachineTailnet | null;
    settingsUrl?: string | null;
    dockerCleanup: boolean;
    /** v-model:metric */
    metric?: Metric;
    onMetricChange?: (metric: Metric) => void;
    onTab?: (tab: 'services' | 'updates' | 'backups') => void;
    onRange?: (range: string) => void;
    onServer?: (action: ServerAction) => void;
    /** The #notices slot. */
    notices?: ReactNode;
    className?: string;
};

const FINISHED = ['succeeded', 'failed', 'cancelled', 'timed_out', 'refused'];

function readingTime(iso: string): { date: string; time: string } {
    const at = new Date(iso);

    return {
        date: at.toLocaleDateString([], {
            day: 'numeric',
            month: 'short',
            year: at.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
        }),
        time: at.toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        }),
    };
}

/** How long ago the machine booted, read from the clock. */
function upSince(booted: number): string {
    return uptimeLabel(Date.now() / 1000 - booted);
}

function rate(bytesPerSecond: number | null | undefined) {
    return bytesPerSecond === null || bytesPerSecond === undefined ? { value: '–', unit: '' } : rateParts(bytesPerSecond);
}

function sinceLabel(iso: string): string {
    return trans('since :date', {
        date: new Date(iso).toLocaleDateString([], {
            day: 'numeric',
            month: 'short',
        }),
    });
}

function runLabel(iso: string): string {
    const date = new Date(iso);
    const time = date.toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    });
    const today = new Date();
    const yesterday = new Date(Date.now() - 86_400_000);
    const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
    const day = same(date, today) ? trans('Today') : same(date, yesterday) ? trans('Yesterday') : date.toLocaleDateString([], { day: 'numeric', month: 'short' });

    return `${day}, ${time}`;
}

export default function MachineOverview({
    machine,
    workspaceSlug,
    live,
    traffic,
    day,
    history,
    range,
    loadingRange,
    overview,
    services,
    canManage,
    online,
    cloudServer,
    tailnet,
    settingsUrl,
    dockerCleanup,
    metric = 'cpu',
    onMetricChange,
    onTab,
    onRange,
    onServer,
    notices,
    className,
}: Props) {
    // Dates and times are shown in the browser's time zone and locale, so they wait for the client.
    const mounted = useMounted();

    const regionCode = machine.region ?? machine.facts?.hosting?.region ?? null;
    const place = placeOf(regionCode, machine.facts?.hosting?.zone);

    const plan = machine.facts?.hosting?.instance_type ?? machine.tier;

    const providerName = machine.provider === 'Other' ? trans('Other') : machine.provider;

    const upFor = (() => {
        const booted = machine.facts?.boot_ts;
        if (!online || !booted || !mounted) return '–';

        return upSince(booted);
    })();

    const summary: { label: string; value: string; mono?: boolean; logo?: boolean }[] = [
        {
            label: trans('Provider'),
            value: plan ? `${providerName} · ${plan}` : providerName,
            logo: true,
        },
        {
            label: trans('Region'),
            value: place ? `${place.city} (${regionCode})` : (regionCode ?? '–'),
        },
        { label: trans('Public IP'), value: machine.ip, mono: true },
        {
            label: trans('Private IP'),
            value: privateAddress(machine) ?? '–',
            mono: true,
        },
        { label: trans('System'), value: systemName(machine) ?? '–' },
        { label: trans('Size'), value: sizeName(machine) ?? '–' },
        {
            label: trans('Agent'),
            value: machine.daemonVersion ? `serverosd ${machine.daemonVersion}` : '–',
        },
        { label: trans('Up for'), value: upFor },
    ];

    const system = (
        [
            [trans('Kernel'), machine.facts?.kernel],
            [trans('Architecture'), machine.facts?.arch],
            [trans('CPU model'), machine.facts?.cpu_model],
            [trans('Zone'), machine.facts?.hosting?.zone],
        ] as [string, string | null | undefined][]
    ).map(([label, value]) => ({ label: label ?? '', value: value || '–' }));

    const cpuNow = live?.cpu ?? machine.cpu;
    const memory = memoryOf({
        ...machine,
        memoryMb: live?.memoryMb ?? machine.memoryMb,
    });

    const memoryReadout = memory ? bytesLabel(memory.used) : '–';

    const lastReading = (() => {
        const last = live?.last;
        if (!last || !mounted) return null;
        const values = [
            last.cpu === null ? null : trans('CPU :percent%', { percent: String(Math.round(last.cpu)) }),
            last.memoryMb === null
                ? null
                : trans('memory :size', {
                      size: bytesLabel(last.memoryMb * 1024 ** 2),
                  }),
        ].filter((value): value is string => value !== null);

        return values.length
            ? trans('Last reading :date at :time: :values.', {
                  ...readingTime(last.at),
                  values: values.join(', '),
              })
            : null;
    })();

    const load = live?.load ?? null;
    const processes = live?.processes ?? null;
    const metrics = [
        [
            { label: trans('Network in'), ...rate(live?.networkIn) },
            { label: trans('Network out'), ...rate(live?.networkOut) },
        ],
        [
            {
                label: trans('Load'),
                value: load ? load[0].toFixed(2) : '–',
                unit: load ? trans('1 min') : '',
            },
            {
                label: trans('Processes'),
                value: processes === null ? '–' : String(processes),
                unit: '',
            },
        ],
    ];

    const cadence = (() => {
        switch (machine.connection) {
            case 'online':
            case 'degraded':
                return trans('every minute');
            case 'demo':
                return '';
            default:
                return machine.lastSeen ? trans('last seen :ago', { ago: machine.lastSeen }) : trans('not reporting yet');
        }
    })();

    const volumes = (() => {
        const devices = new Map((machine.facts?.disks ?? []).map((disk) => [disk.mount, disk.device]));

        return (machine.disks ?? [])
            .filter((disk) => disk.total > 0)
            .toSorted((a, b) => (a.mount === '/' ? -1 : b.mount === '/' ? 1 : b.total - a.total || a.mount.localeCompare(b.mount)))
            .slice(0, 3)
            .map((disk) => {
                const name = disk.mount.split('/').filter(Boolean).pop() ?? '';

                return {
                    key: disk.mount,
                    label:
                        disk.mount === '/'
                            ? trans('Root disk')
                            : trans(':name volume', {
                                  name: name.charAt(0).toUpperCase() + name.slice(1),
                              }),
                    detail: disk.mount === '/' ? (devices.get('/') ?? '/') : disk.mount,
                    size: sizePair(disk.used, disk.total),
                    percent: (disk.used / disk.total) * 100,
                };
            });
    })();

    const storage = (() => {
        const disks = (machine.disks ?? []).filter((disk) => disk.total > 0);
        const total = disks.reduce((sum, disk) => sum + disk.total, 0);
        if (!total) return null;
        const used = disks.reduce((sum, disk) => sum + disk.used, 0);

        return {
            size: sizePair(used, total),
            percent: Math.round((used / total) * 100),
            asOf:
                live?.last && mounted
                    ? trans('as of :date', {
                          date: readingTime(live.last.at).date,
                      })
                    : null,
        };
    })();

    const rootDisk = (() => {
        const disks = (machine.disks ?? []).filter((disk) => disk.total > 0);

        return disks.find((disk) => disk.mount === '/') ?? disks[0] ?? null;
    })();

    const points = range === '24h' ? day : (history ?? day);

    const series = points.map((point) => (metric === 'cpu' ? point.cpu : metric === 'mem' ? point.mem : point.disk));

    const memoryTotal = machine.facts?.memory_bytes ?? 0;

    const scale = (() => {
        const peak = Math.max(0, ...series.map((v) => v ?? 0));
        const ceiling = metric === 'mem' ? Math.max(memoryTotal, peak) : 100;
        const floor = metric === 'mem' ? 256 * 1024 ** 2 : 10;

        return Math.min(ceiling, Math.max(floor, peak * 1.25));
    })();

    function formatValue(value: number): string {
        return metric === 'mem' ? bytesLabel(value) : `${Math.round(value)}%`;
    }

    const stats = (() => {
        const known = series.filter((v): v is number => v !== null);
        if (!known.length) return null;

        return {
            avg: known.reduce((sum, v) => sum + v, 0) / known.length,
            peak: Math.max(...known),
        };
    })();

    const dayCpu = (() => {
        const known = day.map((point) => point.cpu).filter((v): v is number => v !== null);

        return known.length ? Math.round(known.reduce((sum, v) => sum + v, 0) / known.length) : null;
    })();

    const cpuAvg = machine.setup ? null : (dayCpu ?? cpuNow);

    const ranges = [
        { value: '1h', label: trans('last hour') },
        { value: '6h', label: trans('last 6 hours') },
        { value: '24h', label: trans('last 24 hours') },
        { value: '7d', label: trans('last 7 days') },
        { value: '30d', label: trans('last 30 days') },
    ];

    const rangeLabel = ranges.find((r) => r.value === range)?.label ?? '';

    const ticks =
        (
            {
                '1h': ['-60M', '-45M', '-30M', '-15M', 'NOW'],
                '6h': ['-6H', '-4H', '-2H', 'NOW'],
                '24h': ['-24H', '-18H', '-12H', '-6H', 'NOW'],
                '7d': ['-7D', '-6D', '-5D', '-4D', '-3D', '-2D', '-1D', 'NOW'],
                '30d': ['-30D', '-20D', '-10D', 'NOW'],
            } as Record<string, string[]>
        )[range] ?? [];

    const metricLabels: Record<Metric, string> = {
        cpu: trans('CPU'),
        mem: trans('Memory'),
        disk: trans('Disk'),
    };

    const usage: {
        key: string;
        title: string;
        color: string;
        percent: number | null;
        value: string;
        of: string;
        hint?: string;
    }[] = [
        {
            key: 'cpu',
            title: trans('CPU'),
            color: '#3d63ff',
            percent: cpuAvg,
            value: cpuAvg === null ? '–' : trans(':percent% avg', { percent: String(cpuAvg) }),
            of:
                cpuAvg !== null && machine.facts?.cpu_cores
                    ? trans('of :count vCPU', {
                          count: String(machine.facts.cpu_cores),
                      })
                    : '',
        },
        {
            key: 'memory',
            title: trans('Memory'),
            color: '#14b8a6',
            percent: memory?.percent ?? null,
            value: memory ? bytesLabel(memory.used) : '–',
            of: memory
                ? trans('out of :total', {
                      total: bytesLabel(memory.total),
                  })
                : '',
        },
        {
            key: 'disk',
            title: trans('Disk'),
            color: '#a78bfa',
            percent: rootDisk ? (rootDisk.used / rootDisk.total) * 100 : null,
            value: rootDisk ? bytesLabel(rootDisk.used) : '–',
            of: rootDisk ? trans('out of :total', { total: bytesLabel(rootDisk.total) }) : '',
        },
        {
            key: 'traffic',
            title: trans('Traffic'),
            color: '#f0943c',
            percent: null,
            value: traffic ? bytesLabel(traffic.received + traffic.sent) : '–',
            of: traffic ? (traffic.since ? (mounted ? sinceLabel(traffic.since) : '') : trans('this month')) : '',
            hint: traffic
                ? trans(':in in, :out out', {
                      in: bytesLabel(traffic.received),
                      out: bytesLabel(traffic.sent),
                  })
                : undefined,
        },
    ];

    const projectsUrl = onWorkspace(projectsRoutes.index(workspaceSlug)).url;

    const links: {
        key: string;
        icon: FilledIconName;
        label: string;
        detail: string;
        tab?: 'services' | 'updates';
        href?: string;
    }[] = [
        {
            key: 'services',
            icon: 'layers-fill',
            label: trans('Services'),
            detail: String(services),
            tab: 'services',
        },
        {
            key: 'projects',
            icon: 'projects-fill',
            label: trans('Projects'),
            detail: String(overview.projects),
            href: projectsUrl,
        },
        {
            key: 'updates',
            icon: 'update-fill',
            label: trans('Updates'),
            detail: overview.updates.count
                ? trans(':count waiting', {
                      count: String(overview.updates.count),
                  })
                : trans('Up to date'),
            tab: 'updates',
        },
        // What this machine has been saying, and what was done to it (demo machines have no id).
        ...(machine.id
            ? [
                  {
                      key: 'logs',
                      icon: 'file-fill' as const,
                      label: trans('Logs'),
                      detail: '',
                      href: onWorkspace(
                          logsRoutes.index(workspaceSlug, {
                              query: { machine: String(machine.id) },
                          }),
                      ).url,
                  },
                  {
                      key: 'activity',
                      icon: 'activity-fill' as const,
                      label: trans('Activity'),
                      detail: '',
                      href: onWorkspace(
                          activityRoutes.index(workspaceSlug, {
                              query: { machine: String(machine.id) },
                          }),
                      ).url,
                  },
              ]
            : []),
    ];

    const backupRuns = (() => {
        const runs = new Map<string, { at: string; bytes: number; failed: number; total: number }>();
        for (const backup of overview.backups) {
            if (!backup.createdAt || !FINISHED.includes(backup.state)) continue;
            const key = backup.createdAt.slice(0, 16);
            const run = runs.get(key) ?? {
                at: backup.createdAt,
                bytes: 0,
                failed: 0,
                total: 0,
            };
            run.bytes += backup.bytes ?? 0;
            run.total += 1;
            if (backup.state !== 'succeeded') run.failed += 1;
            runs.set(key, run);
        }

        return [...runs.values()].slice(0, 4);
    })();

    const backingUp = overview.backups.some((backup) => !FINISHED.includes(backup.state));

    const cloudBusy = operationActive(cloudServer?.operation ?? null);
    const cloudAccountUrl = cloudServer
        ? onWorkspace(
              integrationRoutes.show({
                  workspace: workspaceSlug,
                  integration: cloudServer.integration.id,
              }),
          ).url
        : null;

    const cloudButtons: { key: ServerAction; label: string }[] = [
        { key: 'reboot', label: trans('Restart') },
        { key: 'power_cycle', label: trans('Power cycle') },
        ...(cloudServer?.can.includes('snapshots') ? [{ key: 'snapshots' as const, label: trans('Snapshots') }] : []),
    ];

    function resize(): void {
        if (cloudServer?.can.includes('resize')) {
            onServer?.('resize');

            return;
        }
        if (cloudServer) {
            toast.info(
                trans('ServerOS can’t resize this :provider server.', {
                    provider: cloudServer.integration.name,
                }),
            );

            return;
        }
        toast.info(trans('Connect its cloud account in Integrations to resize it from here.'), {
            action: {
                label: trans('Open Integrations'),
                onClick: () => router.visit(onWorkspace(workspaceRoutes.integrations(workspaceSlug)).url),
            },
        });
    }

    const linkClass =
        'group flex h-[34px] items-center gap-2.5 rounded-[8px] px-2.5 text-[13px]/5 hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-(--ds-ring) dark:hover:bg-[#222]';
    const smallButton =
        'flex h-[26px] cursor-pointer items-center gap-1 rounded-[7px] border-[0.5px] border-edge-control bg-surface-control pr-[7px] pl-[9px] text-[12px]/4 font-medium text-fg-secondary hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)';

    return (
        <div className={cn('flex min-h-full flex-col xl:flex-row', className)}>
            <div className="flex min-w-0 flex-1 flex-col gap-2.5 px-6 py-4">
                {notices}

                <DashTray icon="machines-fill" title={trans('Summary')} panelClass="px-[18px] pt-3 pb-3.5">
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-4">
                        {summary.map((item) => (
                            <div key={item.label} className="flex min-w-0 flex-col gap-[3px]">
                                <dt className="text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">{item.label}</dt>
                                <dd className="flex min-w-0 items-center gap-1.5">
                                    {item.logo ? <BrandLogo name={machine.provider} size={14} /> : null}
                                    <span
                                        className={`truncate text-fg-primary ${item.mono ? 'font-ui-mono text-[12.5px]/5' : 'text-[13px]/5 font-medium tracking-[-0.01em]'}`}
                                        title={item.value}
                                    >
                                        {item.value}
                                    </span>
                                </dd>
                            </div>
                        ))}
                    </dl>
                </DashTray>

                <div className="flex flex-wrap items-stretch gap-4">
                    <DashTray
                        icon="monitors-fill"
                        title={trans('Live')}
                        className="flex-[1_1_440px]"
                        panelClass="justify-center px-[18px] py-3"
                        meta={cadence ? <span className="text-fg-tertiary">{cadence}</span> : null}
                    >
                        <div className="flex flex-wrap items-center gap-[18px]">
                            <GaugeDial value={cpuNow ?? 0} readout={cpuNow === null ? '–' : `${Math.round(cpuNow)}%`} label={trans('CPU')} tone="blue" />
                            <GaugeDial value={memory?.percent ?? 0} readout={memoryReadout} label={trans('Memory')} tone="teal" />
                            <div className="flex min-w-[150px] flex-1 flex-col">
                                {metrics.map((row, index) => (
                                    <div key={index} className={`flex ${index === 0 ? 'border-b-[0.5px] border-edge-row pb-3' : 'pt-3'}`}>
                                        {row.map((cell, column) => (
                                            <div key={cell.label} className={`flex min-w-0 flex-1 flex-col gap-0.5 ${column === 0 ? 'border-r-[0.5px] border-edge-row' : 'pl-3.5'}`}>
                                                <span className="text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">{cell.label}</span>
                                                <span className="flex items-baseline gap-1">
                                                    <span className="text-[18px]/6 font-medium tracking-[-0.02em] text-fg-primary tabular-nums">{cell.value}</span>
                                                    {cell.unit ? <span className="text-[12px]/4 text-fg-tertiary">{cell.unit}</span> : null}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                ))}
                            </div>
                        </div>
                        {lastReading ? <p className="mt-2.5 text-[12px]/4 text-fg-muted">{lastReading}</p> : null}
                    </DashTray>

                    {place ? (
                        <DashTray
                            icon="globe-fill"
                            title={trans('Location')}
                            className="min-h-[198px] flex-[1_1_262px] sm:max-w-[262px]"
                            panelClass="pt-3 pr-1.5 pl-[18px]"
                            meta={
                                <span className="text-fg-tertiary">
                                    {place.city}, {place.country}
                                </span>
                            }
                        >
                            <div className="min-h-0 flex-1">
                                <MachineGlobe lat={place.lat} lon={place.lon} label={`${machine.name} · ${regionCode}`} />
                            </div>
                        </DashTray>
                    ) : null}
                </div>

                {storage ? (
                    <DashTray
                        icon="database-fill"
                        title={trans('Storage')}
                        panelClass="px-[18px] pt-3 pb-3.5"
                        meta={
                            <span className="text-fg-tertiary tabular-nums">
                                {storage.size.used} / {storage.size.total}
                                {storage.asOf ? <> · {storage.asOf}</> : null}
                            </span>
                        }
                        actions={
                            <span className="flex shrink-0 items-center gap-2">
                                <span className="text-[12.5px]/4 font-medium text-fg-secondary tabular-nums">{storage.percent}%</span>
                                <span className="relative h-1 w-10 overflow-hidden rounded-[2px] bg-[#e6e6e6] dark:bg-[#2a2a2a]" aria-hidden="true">
                                    <span className="absolute inset-y-0 left-0 rounded-[2px] bg-[#6b8cff]" style={{ width: `${storage.percent}%` }} />
                                </span>
                            </span>
                        }
                    >
                        <div className="grid gap-y-4 sm:grid-cols-3">
                            {volumes.map((volume, index) => (
                                <div
                                    key={volume.key}
                                    className={cn(
                                        'flex min-w-0 flex-col gap-2.5',
                                        index > 0 ? 'sm:pl-4' : '',
                                        index < volumes.length - 1 ? 'sm:border-r-[0.5px] sm:border-edge-row sm:pr-4' : '',
                                    )}
                                >
                                    <span className="flex min-w-0 items-center gap-1.5 text-[12px]/4">
                                        <span className="shrink-0 text-fg-tertiary">{volume.label}</span>
                                        <span className="truncate font-ui-mono text-[11px] text-fg-faint">{volume.detail}</span>
                                    </span>
                                    <span className="flex items-baseline gap-1 text-[13px]/5">
                                        <span className="text-[15px] font-medium tracking-[-0.01em] text-fg-primary tabular-nums">{volume.size.used}</span>
                                        <span className="text-fg-tertiary">/ {volume.size.total}</span>
                                    </span>
                                    <div className="overflow-hidden">
                                        <VolumeBars percent={volume.percent} />
                                    </div>
                                </div>
                            ))}
                        </div>
                    </DashTray>
                ) : null}

                <DashTray
                    icon="monitors-fill"
                    aria-label={trans('Usage history')}
                    panelClass="gap-1.5 px-[18px] pt-3 pb-2.5"
                    meta={
                        <span className="flex items-center gap-[9px]">
                            <span className="flex gap-0.5 rounded-[7px] border-[0.5px] border-edge-row bg-surface-well p-0.5" role="group" aria-label={trans('Metric')}>
                                {(['cpu', 'mem', 'disk'] as const).map((key) => (
                                    <button
                                        key={key}
                                        type="button"
                                        className={`flex h-[22px] cursor-pointer items-center rounded-[5px] px-[9px] text-[12px]/4 font-medium tracking-[-0.01em] focus-visible:outline-2 focus-visible:outline-(--ds-ring) ${
                                            metric === key
                                                ? 'border-[0.5px] border-[#dcdcdc] bg-white text-fg-primary shadow-card dark:border-[#363636] dark:bg-[#262626]'
                                                : 'text-fg-tertiary hover:text-fg-secondary'
                                        }`}
                                        aria-pressed={metric === key}
                                        onClick={() => onMetricChange?.(key)}
                                    >
                                        {metricLabels[key]}
                                    </button>
                                ))}
                            </span>
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <button
                                        type="button"
                                        className="flex cursor-pointer items-center gap-1 rounded-md text-[13px]/5 text-fg-tertiary hover:text-fg-secondary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                        aria-busy={loadingRange || undefined}
                                    >
                                        {rangeLabel}
                                        <FilledIcon name="chevron-down" size={12} className="text-fg-muted" />
                                    </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent className="ds-modal min-w-40 font-ui" align="start">
                                    {ranges.map((option) => (
                                        <DropdownMenuItem key={option.value} onSelect={() => onRange?.(option.value)}>
                                            {option.label}
                                            {range === option.value ? <Check className="ml-auto size-3.5" /> : null}
                                        </DropdownMenuItem>
                                    ))}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </span>
                    }
                    actions={
                        stats ? (
                            <>
                                <span className="shrink-0 font-ui-mono text-[10.5px]/3.5 tracking-[0.04em] text-fg-tertiary uppercase max-sm:hidden">
                                    {trans('Avg')} {formatValue(stats.avg)}
                                </span>
                                <span className="shrink-0 font-ui-mono text-[10.5px]/3.5 tracking-[0.04em] text-fg-secondary uppercase">
                                    {trans('Peak')} {formatValue(stats.peak)}
                                </span>
                            </>
                        ) : undefined
                    }
                >
                    <DotRidge
                        values={series}
                        timestamps={points.map((point) => point.ts)}
                        max={scale}
                        format={formatValue}
                        ticks={ticks}
                        long={range === '7d' || range === '30d'}
                        label={trans(':metric over the :range', {
                            metric: metricLabels[metric],
                            range: rangeLabel,
                        })}
                    />
                    {!stats ? <p className="text-[12px]/4 text-fg-muted">{trans('No readings in this stretch yet. Machines report every minute while they’re connected.')}</p> : null}
                </DashTray>

                <DashTray icon="info-fill" title={trans('System')} panelClass="gap-3 px-[18px] pt-3 pb-3.5">
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-4">
                        {system.map((item) => (
                            <div key={item.label} className="flex min-w-0 flex-col gap-[3px]">
                                <dt className="text-[12px]/4 text-fg-tertiary">{item.label}</dt>
                                <dd className="truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary" title={item.value}>
                                    {item.value}
                                </dd>
                            </div>
                        ))}
                    </dl>
                    {machine.facts?.interfaces?.length ? (
                        <div className="flex flex-col">
                            <span className="text-[12px]/4 text-fg-tertiary">{trans('Network interfaces')}</span>
                            {machine.facts.interfaces.map((network) => (
                                <span key={network.name} className="flex gap-3 border-b-[0.5px] border-edge-row py-1.5 font-ui-mono text-[12px]/4 last:border-b-0">
                                    <span className="w-20 shrink-0 text-fg-secondary">{network.name}</span>
                                    <span className="min-w-0 truncate text-fg-tertiary">{network.addresses.join(', ') || trans('No address')}</span>
                                </span>
                            ))}
                        </div>
                    ) : null}
                </DashTray>

                {machine.id && canManage ? (
                    <DashTray icon="folder-fill" title={trans('Disk space')} panelClass="px-[18px] pt-3 pb-3.5">
                        <DiskUsagePanel machineId={machine.id} canManage={canManage} online={online} />
                    </DashTray>
                ) : null}
                {machine.id && canManage && (machine.inventory?.services ?? []).some((service) => service.key.startsWith('docker:')) ? (
                    <DashTray icon="package-fill" title={trans('Docker images and volumes')} panelClass="px-[18px] pt-3 pb-3.5">
                        <DockerPanel machineId={machine.id} canManage={canManage} online={online} cleanup={dockerCleanup} />
                    </DashTray>
                ) : null}
            </div>

            <SideRail>
                {cloudServer ? (
                    <section
                        className="flex flex-col gap-2.5"
                        aria-label={trans('Linked to :provider', {
                            provider: cloudServer.integration.name,
                        })}
                    >
                        <div className="flex items-center gap-2">
                            <h2 className="min-w-0 flex-1 truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-tertiary">
                                {trans('Linked to :provider', {
                                    provider: cloudServer.integration.name,
                                })}
                            </h2>
                            {cloudAccountUrl ? (
                                <Link
                                    href={cloudAccountUrl}
                                    className="flex h-[26px] items-center gap-1 rounded-[7px] border-[0.5px] border-edge-control bg-surface-control pr-[7px] pl-[9px] text-[12px]/4 font-medium text-fg-secondary hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                >
                                    {trans('Account')}
                                    <FilledIcon name="chevron-right" className="text-fg-muted" />
                                </Link>
                            ) : null}
                        </div>
                        <div className="flex items-center gap-2.5">
                            <BrandLogo name={cloudServer.integration.provider} />
                            <span className="flex min-w-0 flex-col text-[13px]">
                                <span className="truncate leading-[18px] font-medium tracking-[-0.01em] text-fg-primary">
                                    {cloudServer.server.typeLabel} · {cloudServer.server.city ?? cloudServer.server.location}
                                </span>
                                <span className="truncate leading-5 text-fg-tertiary">
                                    {cloudServer.server.name} · {cloudServer.integration.label}
                                </span>
                            </span>
                        </div>
                        {cloudBusy && cloudServer.operation ? <OperationSteps operation={cloudServer.operation} /> : null}
                        {canManage && cloudServer.can.includes('power') ? (
                            <div className="flex flex-wrap gap-1.5">
                                {cloudButtons.map((item) => (
                                    <button
                                        key={item.key}
                                        type="button"
                                        className="flex h-[26px] cursor-pointer items-center rounded-[7px] border-[0.5px] border-edge-control bg-surface-control px-[9px] text-[12px]/4 font-medium text-fg-secondary hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring) disabled:cursor-default disabled:opacity-50"
                                        disabled={cloudBusy && item.key !== 'snapshots'}
                                        onClick={() => onServer?.(item.key)}
                                    >
                                        {item.label}
                                    </button>
                                ))}
                            </div>
                        ) : null}
                    </section>
                ) : null}

                {tailnet?.device ? <TailnetSummary device={tailnet.device} settingsUrl={canManage ? settingsUrl : null} /> : null}

                <section className="flex flex-col gap-3">
                    <div className="flex items-center gap-2">
                        <h2 className="flex-1 text-[13px]/5 font-medium tracking-[-0.01em] text-fg-tertiary">{trans('Usage')}</h2>
                        {canManage ? (
                            <button type="button" className={smallButton} onClick={resize}>
                                {trans('Resize')}
                                <FilledIcon name="chevron-right" className="text-fg-muted" />
                            </button>
                        ) : null}
                    </div>
                    {usage.map((item) => (
                        <div key={item.key} className="flex items-start gap-3" title={item.hint}>
                            <span className="pt-px">
                                <UsageRing percent={item.percent} color={item.color} />
                            </span>
                            <span className="flex min-w-0 flex-col text-[13px]">
                                <span className="leading-[18px] font-medium tracking-[-0.01em] text-fg-primary">{item.title}</span>
                                <span className="flex gap-1 leading-5">
                                    <span className="text-fg-secondary">{item.value}</span>
                                    <span className="truncate text-fg-tertiary">{item.of}</span>
                                </span>
                            </span>
                        </div>
                    ))}
                </section>

                <nav className="flex flex-col gap-0.5 border-y-[0.5px] border-edge-tabs py-2.5" aria-label={trans('On this machine')}>
                    {links.map((link) => (
                        <Fragment key={link.key}>
                            {link.href ? (
                                <Link href={link.href} className={linkClass}>
                                    <FilledIcon name={link.icon} className="text-fg-muted" />
                                    <span className="font-medium tracking-[-0.01em] text-fg-secondary group-hover:text-fg-primary">{link.label}</span>
                                    <FilledIcon name="chevron-right" className="text-fg-muted" />
                                    <span className="text-fg-tertiary">{link.detail}</span>
                                </Link>
                            ) : (
                                <button
                                    type="button"
                                    className="group flex h-[34px] cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 text-left text-[13px]/5 hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-(--ds-ring) dark:hover:bg-[#222]"
                                    onClick={() => link.tab && onTab?.(link.tab)}
                                >
                                    <FilledIcon name={link.icon} className="text-fg-muted" />
                                    <span className="font-medium tracking-[-0.01em] text-fg-secondary group-hover:text-fg-primary">{link.label}</span>
                                    <FilledIcon name="chevron-right" className="text-fg-muted" />
                                    <span className="text-fg-tertiary">{link.detail}</span>
                                </button>
                            )}
                        </Fragment>
                    ))}
                </nav>

                <section className="flex flex-col gap-3">
                    <div className="flex items-center gap-2">
                        <h2 className="flex-1 text-[13px]/5 font-medium tracking-[-0.01em] text-fg-tertiary">{trans('Backups')}</h2>
                        <button type="button" className={smallButton} onClick={() => onTab?.('backups')}>
                            {trans('All backups')}
                            <FilledIcon name="chevron-right" className="text-fg-muted" />
                        </button>
                    </div>
                    {backingUp ? (
                        <div className="flex items-center gap-2.5">
                            <svg viewBox="0 0 16 16" className="size-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true">
                                <circle cx="8" cy="8" r="6.88" fill="none" strokeWidth="2.24" className="stroke-[#e4e4e4] dark:stroke-[#262626]" />
                                <path d="M8 1.12a6.88 6.88 0 0 1 6.88 6.88" fill="none" stroke="#3d63ff" strokeWidth="2.24" />
                            </svg>
                            <span className="text-[13px]/5 text-fg-tertiary">{trans('Backup in progress…')}</span>
                        </div>
                    ) : null}
                    {backupRuns.map((run) => (
                        <div key={run.at} className="flex items-center gap-2.5">
                            <FilledIcon name="activity-fill" className={run.failed ? 'text-[#f0695a]' : 'text-fg-muted'} />
                            <span className="min-w-0 flex-1 truncate text-[13px]/5 text-fg-secondary">{mounted ? runLabel(run.at) : ''}</span>
                            {run.failed === run.total ? (
                                <span className="text-[12px]/4 text-[#f0695a]">{trans('Failed')}</span>
                            ) : (
                                <span className="font-ui-mono text-[12px]/4 text-fg-tertiary">{bytesLabel(run.bytes)}</span>
                            )}
                        </div>
                    ))}
                    {!backingUp && !backupRuns.length ? (
                        <p className="text-[13px]/5 text-fg-muted">{overview.backup.schedule === 'off' ? trans('No backups yet. Turn them on in Backups.') : trans('No backups yet.')}</p>
                    ) : null}
                </section>
            </SideRail>
        </div>
    );
}
