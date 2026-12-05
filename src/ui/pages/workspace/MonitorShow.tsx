/** resources/js/pages/workspace/MonitorShow.vue */
import { Ellipsis } from 'lucide-react';
import { Fragment, useEffect, useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTray from '@/ui/components/dash/DashTray';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import MonitorDialog from '@/ui/components/monitors/MonitorDialog';
import ResponseChart from '@/ui/components/monitors/ResponseChart';
import UptimeDays from '@/ui/components/monitors/UptimeDays';
import { address, cadence, clock, dayAndTime, daysUntil, ms, percent, roughly, spelled } from '@/ui/components/monitors/monitors';
import type { MachineOption, Monitor, MonitorChart, MonitorCheckRow, MonitorDay, MonitorIncidentRow, OutageTone } from '@/ui/components/monitors/monitors';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import activityRoutes from '@/ui/routes/workspace/activity';
import agentsRoutes from '@/ui/routes/workspace/agents';
import logsRoutes from '@/ui/routes/workspace/logs';
import machinesRoutes from '@/ui/routes/workspace/machines';
import monitorsRoutes from '@/ui/routes/workspace/monitors';
import type { Workspace, WorkspaceAccess } from '@/ui/types';

type Range = '24h' | '7d';

type Props = {
    workspace: Workspace;
    monitor: Monitor;
    machines: MachineOption[];
    minInterval: number;
    range: Range;
    figures: {
        uptime30: number | null;
        uptime90: number | null;
        averageMs: number | null;
        lastIncident: { startedAt: string; resolvedAt: string | null } | null;
    };
    chart: MonitorChart;
    days: MonitorDay[];
    incidents: { count: number; list: MonitorIncidentRow[] };
    checks: MonitorCheckRow[];
};

type Figure = { value: string; label: string; tone?: string };

const incidentDot: Record<OutageTone, string> = {
    none: 'bg-fg-faint',
    up: 'bg-status-live',
    short: 'bg-[#f5a833]',
    long: 'bg-status-down',
    ongoing: 'bg-status-down',
};

/** Date.now() for the relative times; only effects and timers call it. */
function clockNow(): number {
    return Date.now();
}

function incidentWhen(iso: string): string {
    return new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

function figureBorder(i: number): string {
    return [i < 3 ? 'xl:border-r-[0.5px]' : '', i % 2 === 0 ? 'max-xl:border-r-[0.5px]' : '', i < 2 ? 'max-xl:border-b-[0.5px]' : ''].join(' ');
}

export default function MonitorShow(props: Props) {
    const { workspace, monitor, machines, minInterval, figures, chart, days, incidents, checks } = props;
    const page = usePage<{ workspaceAccess: WorkspaceAccess | null; agentsPreview?: boolean }>();
    const agentsPreview = page.props.agentsPreview === true;
    const canManage = page.props.workspaceAccess?.permissions.includes('manage-machines') ?? false;

    // 0 until mounted: times are worked out in the browser, in the viewer's time zone.
    const [now, setNow] = useState(0);
    const [busy, setBusy] = useState<'check' | 'pause' | 'remove' | null>(null);
    const [editing, setEditing] = useState(false);
    const [removing, setRemoving] = useState(false);
    const [allIncidents, setAllIncidents] = useState(false);
    const [range, setRangeState] = useState<Range>(props.range);

    const editingRef = useRef(editing);
    useEffect(() => {
        editingRef.current = editing;
    });

    useEffect(() => {
        const start = setTimeout(() => setNow(clockNow()));
        const tick = setInterval(() => setNow(clockNow()), 5000);
        const reload = setInterval(() => {
            if (document.visibilityState === 'visible' && !editingRef.current) {
                router.reload({ except: ['machines', 'workspace'] });
            }
        }, 20000);

        return () => {
            clearTimeout(start);
            clearInterval(tick);
            clearInterval(reload);
        };
    }, []);

    const route = { workspace: workspace.slug, monitor: monitor.id };

    const monitorsUrl = onWorkspace(monitorsRoutes.index(workspace.slug)).url;

    const machine = machines.find((m) => m.id === monitor.machineId) ?? null;

    const machineUrl = machine ? onWorkspace(machinesRoutes.show({ workspace: workspace.slug, machine: machine.id })).url : null;

    // When a check fails, the next questions are what the machine logged and what changed on it.
    const machineLinks = (() => {
        if (!machine) return [];
        const query = { query: { machine: String(machine.id) } };

        return [
            { label: trans('Logs'), href: onWorkspace(logsRoutes.index(workspace.slug, query)).url },
            { label: trans('Activity'), href: onWorkspace(activityRoutes.index(workspace.slug, query)).url },
        ];
    })();

    const agentUrl = onWorkspace(agentsRoutes.index(workspace.slug, { query: { from: `monitor:${monitor.id}` } })).url;

    const dot = {
        up: 'bg-status-live',
        down: 'bg-status-down',
        pending: 'bg-fg-faint',
        paused: 'bg-fg-faint',
    }[monitor.status];

    const status = (() => {
        const m = monitor;
        if (m.status === 'paused') {
            return { text: trans('Paused'), tone: 'text-fg-muted' };
        }
        if (m.status === 'pending') {
            return m.error
                ? { text: trans('Failing: :error', { error: String(m.error) }), tone: 'text-status-pending' }
                : { text: trans('Waiting for the first check'), tone: 'text-fg-muted' };
        }
        const up = m.status === 'up';
        const tone = up ? 'text-status-live' : 'text-status-down';
        if (!m.since || !now) return { text: up ? trans('Up') : trans('Down'), tone };
        const seconds = (now - new Date(m.since).getTime()) / 1000;

        return {
            text: up ? trans('Up for :time', { time: roughly(m.since, now) }) : trans('Down for :time', { time: spelled(seconds) }),
            tone,
        };
    })();

    const mutedUntil = monitor.mutedUntil ? (now ? dayAndTime(monitor.mutedUntil, now) : '') : null;

    const tiles: Figure[] = (() => {
        const m = monitor;
        const f = figures;
        const list: Figure[] = [
            { value: percent(f.uptime30), label: trans('Uptime, 30 days') },
            { value: ms(f.averageMs), label: trans('Average response, 24 hours') },
        ];

        if (!f.lastIncident) {
            list.push({ value: trans('None'), label: trans('Incidents so far') });
        } else if (!f.lastIncident.resolvedAt) {
            list.push({ value: now ? roughly(f.lastIncident.startedAt, now) : '', label: trans('Into the current incident'), tone: 'text-status-down' });
        } else {
            list.push({ value: now ? roughly(f.lastIncident.resolvedAt, now) : '', label: trans('Since the last incident') });
        }

        const https = m.type === 'http' && (m.url ?? '').toLowerCase().startsWith('https');
        if (https) {
            const days = now ? daysUntil(m.sslExpiresAt, now) : null;
            list.push({
                value: days === null ? '–' : days < 0 ? trans('Expired') : trans(days === 1 ? '1 day' : ':count days', { count: String(days) }),
                label: trans('Until the certificate expires'),
                tone: days === null ? undefined : days < 7 ? 'text-status-down' : days < 14 ? 'text-status-pending' : undefined,
            });
        } else {
            list.push({ value: m.lastCheckedAt ? (now ? roughly(m.lastCheckedAt, now) : '') : '–', label: trans('Since the last check') });
        }

        return list;
    })();

    const incidentRows = allIncidents ? incidents.list : incidents.list.slice(0, 5);

    function incidentTitle(incident: MonitorIncidentRow): string {
        const time = spelled(incident.seconds);

        return incident.resolvedAt ? trans('Down for :time', { time }) : trans('Down for :time so far', { time });
    }

    function setRange(value: Range): void {
        setRangeState(value);
        router.get(
            onWorkspace(monitorsRoutes.show(route, { query: value === '24h' ? {} : { range: value } })).url,
            {},
            { only: ['chart', 'range'], preserveScroll: true, preserveState: true, replace: true },
        );
    }

    function checkNow(): void {
        setBusy('check');
        router.post(onWorkspace(monitorsRoutes.check(route)).url, {}, { preserveScroll: true, onFinish: () => setBusy(null) });
    }

    function togglePause(): void {
        setBusy('pause');
        router.patch(onWorkspace(monitorsRoutes.pause(route)).url, { paused: !monitor.paused }, { preserveScroll: true, onFinish: () => setBusy(null) });
    }

    function mute(minutes: number): void {
        router.post(onWorkspace(monitorsRoutes.mute(route)).url, { minutes }, { preserveScroll: true });
    }

    function unmute(): void {
        router.delete(onWorkspace(monitorsRoutes.unmute(route)).url, { preserveScroll: true });
    }

    function remove(): void {
        if (busy === 'remove') return;
        setBusy('remove');
        router.delete(onWorkspace(monitorsRoutes.destroy(route)).url, { onFinish: () => setBusy(null) });
    }

    const muteOptions = [
        { minutes: 60, label: trans('1 hour') },
        { minutes: 240, label: trans('4 hours') },
        { minutes: 1440, label: trans('1 day') },
    ];

    return (
        <>
            <Head title={monitor.name} />

            <DashHeader
                crumbs={[{ label: trans('Monitors'), href: monitorsUrl }, { label: monitor.name }]}
                actions={
                    canManage ? (
                        <>
                            {monitor.status === 'down' && agentsPreview ? <DashButton label={trans('Fix with an agent')} href={agentUrl} /> : null}
                            <DashButton label={monitor.paused ? trans('Resume') : trans('Pause')} loading={busy === 'pause'} disabled={busy !== null} onClick={togglePause} />
                            <DashButton label={trans('Check now')} loading={busy === 'check'} disabled={busy !== null || monitor.paused} onClick={checkNow} />
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <DashButton icon={Ellipsis} aria-label={trans('More actions')} title={trans('More actions')} />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent className="ds-modal min-w-52 font-ui" align="end">
                                    <DropdownMenuItem onSelect={() => setEditing(true)}>{trans('Edit monitor')}</DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    {monitor.mutedUntil ? (
                                        <DropdownMenuItem onSelect={unmute}>{trans('Unmute alerts')}</DropdownMenuItem>
                                    ) : (
                                        muteOptions.map((option) => (
                                            <DropdownMenuItem key={option.minutes} onSelect={() => mute(option.minutes)}>
                                                {trans('Mute alerts for :label', { label: option.label })}
                                            </DropdownMenuItem>
                                        ))
                                    )}
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem variant="destructive" className="text-status-down!" onSelect={() => setRemoving(true)}>
                                        {trans('Delete monitor')}
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </>
                    ) : undefined
                }
            />

            <div className="flex flex-col gap-6 px-5 pt-7 pb-8 md:px-8">
                <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex min-w-0 items-center gap-2.5">
                        <span className={cn('size-2 shrink-0 rounded-full', dot)} aria-hidden="true" />
                        <h1 className="truncate text-[20px]/7 font-medium tracking-[-0.015em] text-fg-primary">{monitor.name}</h1>
                    </div>
                    <p className="flex flex-wrap items-center text-[13px]/5 tracking-[-0.005em] text-fg-tertiary">
                        <span className={status.tone}>{status.text}</span>
                        <span className="mx-1.5" aria-hidden="true">
                            ·
                        </span>
                        {monitor.type === 'http' && monitor.url ? (
                            <a href={monitor.url} target="_blank" rel="noopener noreferrer" className="hover:text-fg-secondary hover:underline hover:underline-offset-4">
                                {address(monitor)}
                            </a>
                        ) : (
                            <span>{address(monitor)}</span>
                        )}
                        <span className="mx-1.5" aria-hidden="true">
                            ·
                        </span>
                        <span>
                            {cadence(monitor.interval)}
                            {machine && machineUrl ? (
                                <>
                                    {trans(', on') + ' '}
                                    <Link href={machineUrl} className="hover:text-fg-secondary hover:underline hover:underline-offset-4">
                                        {machine.name}
                                    </Link>
                                </>
                            ) : null}
                        </span>
                        {machineLinks.map((link) => (
                            <Fragment key={link.label}>
                                <span className="mx-1.5" aria-hidden="true">
                                    ·
                                </span>
                                <Link href={link.href} className="hover:text-fg-secondary hover:underline hover:underline-offset-4">
                                    {link.label}
                                </Link>
                            </Fragment>
                        ))}
                        {mutedUntil !== null ? (
                            <>
                                <span className="mx-1.5" aria-hidden="true">
                                    ·
                                </span>
                                <span className="text-status-pending">{trans('Alerts muted until :time', { time: mutedUntil })}</span>
                            </>
                        ) : !monitor.alerts ? (
                            <>
                                <span className="mx-1.5" aria-hidden="true">
                                    ·
                                </span>
                                <span>{trans('Alerts off')}</span>
                            </>
                        ) : null}
                    </p>
                </div>

                <DashTray icon="house-fill" title={trans('Overview')}>
                    <div className="grid grid-cols-2 xl:grid-cols-4">
                        {tiles.map((figure, i) => (
                            <div key={figure.label} className={cn('flex min-w-0 flex-col gap-0.5 border-edge-tabs px-4 py-3.5', figureBorder(i))}>
                                <span className={cn('truncate text-[24px]/8 font-medium tracking-[-0.02em] tabular-nums', figure.tone ?? 'text-fg-primary')}>{figure.value}</span>
                                <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-tertiary">{figure.label}</span>
                            </div>
                        ))}
                    </div>
                </DashTray>

                <ResponseChart chart={chart} range={range} now={now || undefined} onRangeChange={setRange} />

                <UptimeDays days={days} uptime={figures.uptime90} />

                <div className="grid gap-4 lg:grid-cols-2">
                    <DashTray icon="info-fill" title={trans('Incidents')} meta={trans(':count in 90 days', { count: String(incidents.count) })}>
                        {incidents.list.length ? (
                            <ul className="pt-3">
                                {incidentRows.map((incident) => (
                                    <li key={incident.id} className="flex items-center gap-3 border-b-[0.5px] border-edge-tabs px-4 py-2.5 last:border-b-0">
                                        <span className={cn('size-2 shrink-0 rounded-full', incidentDot[incident.tone])} aria-hidden="true" />
                                        <span className="flex min-w-0 flex-1 flex-col">
                                            <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary">{incidentTitle(incident)}</span>
                                            <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-tertiary" title={incident.cause}>
                                                {incident.cause}
                                            </span>
                                        </span>
                                        {(incident.issues ?? []).map((issue) => (
                                            <a
                                                key={issue.url}
                                                href={issue.url}
                                                target="_blank"
                                                rel="noopener"
                                                className="flex shrink-0 items-center gap-1 rounded-[5px] px-1 font-ui-mono text-[12px]/4 text-fg-secondary hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                                title={trans('Its issue in Linear')}
                                            >
                                                {issue.key}
                                                <FilledIcon name="open-fill" size={11} className="text-fg-muted" />
                                            </a>
                                        ))}
                                        <time className="shrink-0 text-[12px]/4 tracking-[-0.005em] whitespace-nowrap text-fg-muted" dateTime={incident.startedAt}>
                                            {now ? incidentWhen(incident.startedAt) : ''}
                                        </time>
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <p className="flex flex-1 items-center justify-center px-4 py-10 text-center text-[13px]/5 text-fg-muted">{trans('No downtime in the last 90 days.')}</p>
                        )}
                        {incidents.list.length > 5 ? (
                            <button
                                type="button"
                                className="cursor-pointer border-t-[0.5px] border-edge-tabs px-4 py-2.5 text-left text-[12.5px]/4 font-medium text-fg-tertiary hover:text-fg-primary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)"
                                onClick={() => setAllIncidents(!allIncidents)}
                            >
                                {allIncidents ? trans('Show fewer') : trans('Show all :count', { count: String(incidents.list.length) })}
                            </button>
                        ) : null}
                    </DashTray>

                    <DashTray icon="activity-fill" title={trans('Recent checks')} meta={cadence(monitor.interval)}>
                        {checks.length ? (
                            <ul className="pt-3">
                                {checks.map((check) => (
                                    <li key={check.id} className="flex h-9 items-center gap-3 border-b-[0.5px] border-edge-tabs px-4 last:border-b-0">
                                        <time className="w-11 shrink-0 font-ui-mono text-[12px]/4 text-fg-muted" dateTime={check.at} title={now ? dayAndTime(check.at, now) : undefined}>
                                            {now ? clock(check.at) : ''}
                                        </time>
                                        <span className={cn('size-1.5 shrink-0 rounded-full', check.ok ? 'bg-status-live' : 'bg-status-down')} aria-hidden="true" />
                                        <span className="min-w-0 flex-1 truncate text-[13px]/5 tracking-[-0.005em] text-fg-secondary" title={check.error ?? undefined}>
                                            {check.label}
                                        </span>
                                        <span className="shrink-0 text-[13px]/5 tracking-[-0.005em] whitespace-nowrap text-fg-primary tabular-nums">{ms(check.ms)}</span>
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <p className="flex flex-1 items-center justify-center px-4 py-10 text-center text-[13px]/5 text-fg-muted">
                                {monitor.paused
                                    ? trans('Paused. Resume it to check again.')
                                    : monitor.lastCheckedAt
                                      ? trans('No checks in the last 7 days.')
                                      : trans('The first check runs within a few seconds.')}
                            </p>
                        )}
                    </DashTray>
                </div>
            </div>

            <MonitorDialog open={editing} onOpenChange={setEditing} monitor={monitor} machines={machines} minInterval={minInterval} />

            <Dialog open={removing} onOpenChange={setRemoving}>
                <DialogContent className="gap-0 p-0 font-ui sm:max-w-md">
                    <div className="flex flex-col gap-1 p-5">
                        <DialogTitle className="text-[15px]/6 font-medium text-fg-primary">{trans('Delete :name?', { name: monitor.name })}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                            {trans('Its checks, incidents and uptime history go with it. Pause it instead to keep the history.')}
                        </DialogDescription>
                    </div>
                    <div className="dash-card-footer gap-2">
                        <DashButton label={trans('Cancel')} onClick={() => setRemoving(false)} />
                        <DashButton variant="danger" label={trans('Delete monitor')} loading={busy === 'remove'} onClick={remove} />
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
