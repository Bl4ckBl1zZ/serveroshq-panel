/** resources/js/pages/workspace/Monitors.vue */
import { CirclePause, CircleX, Ellipsis, Lock, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import DashTray from '@/ui/components/dash/DashTray';
import FilterPills from '@/ui/components/dash/FilterPills';
import GaugeDial from '@/ui/components/dash/GaugeDial';
import SearchWell from '@/ui/components/dash/SearchWell';
import type { SearchWellHandle } from '@/ui/components/dash/SearchWell';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import ToolbarButton from '@/ui/components/dash/ToolbarButton';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import AlertsDialog from '@/ui/components/monitors/AlertsDialog';
import MonitorDialog from '@/ui/components/monitors/MonitorDialog';
import MonitorTabs from '@/ui/components/monitors/MonitorTabs';
import { address, byUrgency, dayBar, daysUntil, every, host, lasting, ms, percent, relative, shortError, uptimeTone } from '@/ui/components/monitors/monitors';
import type { MachineOption, MonitorRow, MonitorStatus } from '@/ui/components/monitors/monitors';
import IncidentDialog from '@/ui/components/status/IncidentDialog';
import type { Incident } from '@/ui/components/status/IncidentDialog';
import CardLine from '@/ui/components/summary/CardLine';
import StatGrid from '@/ui/components/summary/StatGrid';
import type { Stat } from '@/ui/components/summary/StatGrid';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { useSelfHosted } from '@/ui/composables/useSelfHosted';
import { brandMark } from '@/ui/lib/brandLogos';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import monitorsRoutes from '@/ui/routes/workspace/monitors';
import settingsRoutes from '@/ui/routes/workspace/settings';
import type { Workspace, WorkspaceAccess } from '@/ui/types';

type Props = {
    workspace: Workspace;
    monitors: MonitorRow[];
    uptime: number | null;
    machines: MachineOption[];
    limit: number;
    minInterval: number;
    alerts: {
        email: boolean;
        webhook: string | null;
        webhookSet: boolean;
        telegram: { chat: string | null; set: boolean };
        muted: string[];
    };
    incidents: Incident[];
    statusPage: {
        available: boolean;
        set: boolean;
        live: boolean;
        url: string | null;
        shown: number;
    };
};

type Filter = 'all' | MonitorStatus;

type Look = {
    key: string;
    kind: 'down' | 'cert' | 'paused';
    title: string;
    line: string;
    faint: string | null;
    monitor: MonitorRow;
};

const impactDot: Record<Incident['impact'], string> = {
    degraded: 'bg-status-pending',
    partial: 'bg-status-pending',
    major: 'bg-status-down',
};

/** The monitors a bulk action runs on: picked ones on screen, and no paused ones for a check. */
export function bulkTargets<T extends { id: number; paused: boolean }>(shown: T[], picked: Record<number, boolean>, action: 'check' | 'pause' | 'resume'): T[] {
    const selected = shown.filter((m) => picked[m.id]);

    return action === 'check' ? selected.filter((m) => !m.paused) : selected;
}

/** Date.now() for the relative times; only effects and timers call it. */
function clockNow(): number {
    return Date.now();
}

function hasLogo(m: MonitorRow): boolean {
    return Boolean(m.service?.icon) || brandMark(`${m.name} ${m.service?.name ?? ''} ${m.service?.image ?? ''}`) !== null;
}

export default function Monitors({ workspace, monitors, uptime, machines, limit, minInterval, alerts, incidents, statusPage }: Props) {
    const selfHosted = useSelfHosted();
    const page = usePage<{ workspaceAccess: WorkspaceAccess | null }>();
    const canManage = page.props.workspaceAccess?.permissions.includes('manage-machines') ?? false;

    const [tab, setTab] = useState<'monitors' | 'incidents'>('monitors');
    const [filter, setFilter] = useState<Filter>('all');
    const [search, setSearch] = useState('');
    const [machineFilter, setMachineFilter] = useState<number | null>(null);
    const [picked, setPicked] = useState<Record<number, boolean>>({});
    const [creating, setCreating] = useState(false);
    const [editing, setEditing] = useState<MonitorRow | null>(null);
    const [editOpen, setEditOpen] = useState(false);
    const [removing, setRemoving] = useState<MonitorRow | null>(null);
    const [removeBusy, setRemoveBusy] = useState(false);
    const [alertsOpen, setAlertsOpen] = useState(false);
    const [incidentOpen, setIncidentOpen] = useState(false);
    const [incidentShown, setIncidentShown] = useState<Incident | null>(null);
    const [bulkBusy, setBulkBusy] = useState(false);
    // 0 until mounted: relative times are only worked out in the browser.
    const [now, setNow] = useState(0);
    const searchWell = useRef<SearchWellHandle>(null);

    function since(iso: string | null): string {
        return now ? lasting(iso, now) : '';
    }

    const full = monitors.length >= limit;
    const counts = {
        all: monitors.length,
        up: monitors.filter((m) => m.status === 'up').length,
        down: monitors.filter((m) => m.status === 'down').length,
        paused: monitors.filter((m) => m.status === 'paused').length,
        pending: monitors.filter((m) => m.status === 'pending').length,
    };

    const pills = (
        [
            { value: 'all', label: trans('All'), count: counts.all },
            { value: 'down', label: trans('Down'), count: counts.down },
            { value: 'up', label: trans('Up'), count: counts.up },
            { value: 'paused', label: trans('Paused'), count: counts.paused },
            { value: 'pending', label: trans('Checking'), count: counts.pending },
        ] as { value: Filter; label: string; count: number }[]
    ).filter((pill) => pill.value === 'all' || pill.count > 0);

    const monitorMachines = (() => {
        const seen = new Map<number, NonNullable<MonitorRow['machine']>>();
        for (const monitor of monitors) {
            if (monitor.machine) seen.set(monitor.machine.id, monitor.machine);
        }

        return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
    })();

    const machineLabel = monitorMachines.find((m) => m.id === machineFilter)?.name ?? trans('All machines');

    const shown = (() => {
        const needle = search.trim().toLowerCase();

        return monitors
            .filter(
                (m) =>
                    (filter === 'all' || m.status === filter) &&
                    (machineFilter === null || m.machine?.id === machineFilter) &&
                    (!needle || `${m.name} ${m.target} ${m.machine?.name ?? ''}`.toLowerCase().includes(needle)),
            )
            .sort(byUrgency);
    })();

    // Only rows on screen count, so bulk actions never reach monitors the filters hide.
    const selected = shown.filter((m) => picked[m.id]);
    const allPicked = shown.length > 0 && shown.every((m) => picked[m.id]);
    function setAllPicked(on: boolean): void {
        const next = { ...picked };
        for (const m of shown) next[m.id] = on;
        setPicked(next);
    }
    const somePicked = selected.length > 0 && !allPicked;

    const responseAverage = (() => {
        const values = monitors.filter((m) => m.status === 'up' && m.responseMs !== null).map((m) => m.responseMs as number);

        return values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null;
    })();

    const openIncidents = incidents.filter((i) => !i.resolvedAt).length;

    const stats: [Stat, Stat, Stat, Stat] = [
        { label: trans('Monitors'), value: counts.all },
        {
            label: trans('Down'),
            value: counts.down,
            unit: counts.down ? trans('now') : undefined,
            tone: counts.down ? 'text-status-down' : undefined,
        },
        { label: trans('Paused'), value: counts.paused },
        { label: trans('Incidents'), value: openIncidents },
    ];

    const needsLook: Look[] = (() => {
        const out: Look[] = [];
        for (const m of monitors.filter((m) => m.status === 'down')) {
            const error = m.error?.replace(/\.$/, '') ?? null;
            out.push({
                key: `down-${m.id}`,
                kind: 'down',
                title: m.name,
                line: m.since && now ? trans('Down for :time,', { time: lasting(m.since, now) }) : trans('Down'),
                faint: error ? error.charAt(0).toLowerCase() + error.slice(1) : null,
                monitor: m,
            });
        }
        for (const m of monitors) {
            const days = now ? daysUntil(m.sslExpiresAt, now) : null;
            if (m.status === 'paused' || days === null || days > 14) continue;
            out.push({
                key: `cert-${m.id}`,
                kind: 'cert',
                title: host(m),
                line: days < 0 ? trans('Certificate expired') : trans('Certificate expires'),
                faint: days < 0 ? null : days === 0 ? trans('today') : trans(days === 1 ? 'in :days day' : 'in :days days', { days: String(days) }),
                monitor: m,
            });
        }
        for (const m of monitors.filter((m) => m.status === 'paused')) {
            const who = m.pausedBy?.name?.split(' ')[0];
            out.push({
                key: `paused-${m.id}`,
                kind: 'paused',
                title: m.name,
                line: who ? trans('Paused by :name', { name: who }) : trans('Paused'),
                faint: m.pausedBy && now ? relative(m.pausedBy.at, now) : null,
                monitor: m,
            });
        }

        return out;
    })();

    const statusPageAddress = statusPage.url?.replace(/^https?:\/\//, '').replace(/\/$/, '');
    const statusPageHref = onWorkspace(settingsRoutes.statusPage(workspace.slug)).url;
    const recentIncidents = [...incidents]
        .sort((a, b) => Number(a.resolvedAt !== null) - Number(b.resolvedAt !== null) || b.startedAt.localeCompare(a.startedAt))
        .slice(0, 4);

    const alertChannels = [alerts.email ? trans('Email') : null, alerts.webhookSet ? trans('Webhook') : null, alerts.telegram?.set ? trans('Telegram') : null]
        .filter(Boolean)
        .join(', ');

    const planLine = selfHosted
        ? trans(':length of :limit monitors on this install.', { length: String(monitors.length), limit: String(limit) })
        : trans(':length of :limit monitors on your plan.', { length: String(monitors.length), limit: String(limit) });

    const fullTitle = full
        ? selfHosted
            ? trans('This install allows :limit monitors', { limit: String(limit) })
            : trans('Your plan includes :limit monitors', { limit: String(limit) })
        : undefined;

    const incidentStates: Record<Incident['state'], string> = {
        investigating: trans('Investigating'),
        identified: trans('Identified'),
        monitoring: trans('Monitoring'),
        resolved: trans('Resolved'),
    };

    function badge(m: MonitorRow): { status: DashStatus; label: string } {
        switch (m.status) {
            case 'up':
                return { status: 'live', label: trans('Up') };
            case 'down':
                return { status: 'down', label: trans('Down') };
            case 'paused':
                return { status: 'stopped', label: trans('Paused') };
            default:
                return { status: 'pending', label: trans('Checking') };
        }
    }

    function statusDetail(m: MonitorRow): string {
        if (m.status === 'down') {
            const error = shortError(m.error);

            return [m.since ? since(m.since) : null, error].filter(Boolean).join(', ');
        }
        if (m.status === 'pending') return m.error ? (shortError(m.error) ?? '') : '';

        return m.since ? since(m.since) : '';
    }

    function showHref(m: MonitorRow): string {
        return onWorkspace(monitorsRoutes.show({ workspace: workspace.slug, monitor: m.id })).url;
    }

    function open(m: MonitorRow): void {
        router.visit(showHref(m));
    }

    function checkNow(m: MonitorRow, after?: () => void): void {
        router.post(workspacePath(`/monitors/${m.id}/check`), {}, { preserveScroll: true, onFinish: () => after?.() });
    }

    function setPaused(m: MonitorRow, paused: boolean, after?: () => void): void {
        router.patch(workspacePath(`/monitors/${m.id}/pause`), { paused }, { preserveScroll: true, onFinish: () => after?.() });
    }

    function mute(m: MonitorRow, minutes: number): void {
        router.post(workspacePath(`/monitors/${m.id}/mute`), { minutes }, { preserveScroll: true });
    }

    function unmute(m: MonitorRow): void {
        router.delete(workspacePath(`/monitors/${m.id}/mute`), { preserveScroll: true });
    }

    function edit(m: MonitorRow): void {
        setEditing(m);
        setEditOpen(true);
    }

    function remove(): void {
        const m = removing;
        if (!m || removeBusy) return;
        setRemoveBusy(true);
        router.delete(workspacePath(`/monitors/${m.id}`), {
            preserveScroll: true,
            onFinish: () => {
                setRemoveBusy(false);
                setRemoving(null);
            },
        });
    }

    function bulk(action: 'check' | 'pause' | 'resume'): void {
        const queue = bulkTargets(shown, picked, action);
        setBulkBusy(true);
        const next = (): void => {
            const m = queue.shift();
            if (!m) {
                setBulkBusy(false);
                setPicked({});

                return;
            }
            if (action === 'check') checkNow(m, next);
            else setPaused(m, action === 'pause', next);
        };
        next();
    }

    function showIncident(incident: Incident | null): void {
        setIncidentShown(incident);
        setIncidentOpen(true);
    }

    function selectTab(next: 'monitors' | 'incidents'): void {
        setTab(next);
        const url = new URL(window.location.href);
        if (next === 'incidents') url.searchParams.set('tab', 'incidents');
        else url.searchParams.delete('tab');
        window.history.replaceState(window.history.state, '', url);
    }

    // The reload skips while a dialog or a bulk action is open; the interval reads them live.
    const busyRef = useRef({ creating, editOpen, bulkBusy });
    useEffect(() => {
        busyRef.current = { creating, editOpen, bulkBusy };
    });

    const mountRef = useRef({ canManage, full });
    useEffect(() => {
        mountRef.current = { canManage, full };
    });

    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const start = setTimeout(() => {
            if (params.get('tab') === 'incidents') setTab('incidents');
            if (params.has('new') && mountRef.current.canManage && !mountRef.current.full) {
                setCreating(true);
            }
            setNow(clockNow());
        });
        const tick = setInterval(() => setNow(clockNow()), 5000);
        const reload = setInterval(() => {
            const busy = busyRef.current;
            if (document.visibilityState === 'visible' && !busy.creating && !busy.editOpen && !busy.bulkBusy) {
                router.reload({ only: ['monitors', 'uptime', 'incidents'] });
            }
        }, 15000);

        function onKey(event: KeyboardEvent): void {
            const target = event.target as HTMLElement | null;
            if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '') && !target?.isContentEditable) {
                event.preventDefault();
                searchWell.current?.focus();
            }
        }
        window.addEventListener('keydown', onKey);

        return () => {
            clearTimeout(start);
            clearInterval(tick);
            clearInterval(reload);
            window.removeEventListener('keydown', onKey);
        };
    }, []);

    return (
        <>
            <Head title={trans('Monitors')} />

            <DashHeader
                crumbs={[{ label: trans('Monitors') }]}
                actions={
                    canManage ? (
                        <>
                            <DashButton
                                label={trans('Alerts')}
                                title={alertChannels ? trans('Alerts go to :channels', { channels: alertChannels }) : trans('Alerts are off')}
                                onClick={() => setAlertsOpen(true)}
                            />
                            <DashButton variant="primary" icon={Plus} label={trans('New monitor')} disabled={full || limit === 0} title={fullTitle} onClick={() => setCreating(true)} />
                        </>
                    ) : undefined
                }
            />

            <div className="flex min-h-full flex-col">
                <MonitorTabs active={tab} local onSelect={selectTab} />

                {tab === 'monitors' ? (
                    monitors.length === 0 ? (
                        <div className="flex flex-1 flex-col items-center justify-center px-6 py-20 text-center">
                            <span
                                className="flex size-10 items-center justify-center rounded-[10px] border-[0.5px] border-edge-control bg-surface-raised text-fg-tertiary shadow-tile"
                                aria-hidden="true"
                            >
                                <FilledIcon name="monitors-fill" size={20} />
                            </span>
                            <h2 className="mt-4 text-[15px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('No monitors yet')}</h2>
                            <p className="mt-1 max-w-sm text-[13px]/5 text-fg-tertiary">
                                {trans('Add a URL or a port. ServerOS checks it every :value and emails you, or posts to Slack, when it stops answering.', {
                                    value: every(Math.max(60, minInterval)),
                                })}
                            </p>
                            {canManage && limit > 0 ? (
                                <DashButton className="mt-5" variant="primary" icon={Plus} label={trans('New monitor')} onClick={() => setCreating(true)} />
                            ) : limit === 0 ? (
                                <p className="mt-4 text-[13px]/5 text-fg-muted">{trans('Monitors come with every plan.')}</p>
                            ) : null}
                        </div>
                    ) : (
                        <>
                            <div className="grid grid-cols-1 gap-3 px-5 pt-3.5 pb-1 md:grid-cols-2 xl:grid-cols-[480px_minmax(0,1fr)_minmax(0,1fr)] xl:[&>*]:min-h-[214px]">
                                <DashTray
                                    icon="monitors-fill"
                                    title={trans('Uptime')}
                                    className="md:col-span-2 xl:col-span-1"
                                    panelClass="px-[18px] py-3"
                                    meta={<span className="text-fg-tertiary">{trans('last 30 days')}</span>}
                                >
                                    <div className="flex items-center gap-[18px]">
                                        <GaugeDial
                                            value={uptime ?? 0}
                                            readout={percent(uptime)}
                                            label={trans('Uptime')}
                                            tone={uptime === null || uptime >= 99.5 ? 'green' : uptime >= 95 ? 'amber' : 'red'}
                                            className="shrink-0"
                                        />
                                        <GaugeDial
                                            value={Math.min(100, ((responseAverage ?? 0) / 600) * 100)}
                                            readout={ms(responseAverage)}
                                            label={trans('Response')}
                                            tone="sky"
                                            className="shrink-0 max-sm:hidden"
                                        />
                                        <StatGrid stats={stats} />
                                    </div>
                                </DashTray>

                                <DashTray
                                    icon="info-fill"
                                    title={trans('Needs a look')}
                                    panelClass="gap-2.5 px-[18px] py-3"
                                    meta={
                                        needsLook.length ? (
                                            <span className="text-fg-tertiary">
                                                {needsLook.length === 1 ? trans('1 monitor') : trans(':count monitors', { count: String(needsLook.length) })}
                                            </span>
                                        ) : null
                                    }
                                >
                                    {needsLook.length === 0 ? (
                                        <p className="flex items-center gap-2.5 text-[13px]/5 text-fg-tertiary">
                                            <FilledIcon name="check" className="text-status-live" />
                                            {trans('Nothing needs a look.')}
                                        </p>
                                    ) : null}
                                    {needsLook.slice(0, 3).map((item) => (
                                        <a
                                            key={item.key}
                                            href={showHref(item.monitor)}
                                            className="-mx-1.5 flex items-start gap-3 rounded-[6px] px-1.5 text-[13px] hover:bg-surface-hover"
                                            onClick={(e) => {
                                                e.preventDefault();
                                                open(item.monitor);
                                            }}
                                        >
                                            <span className="flex pt-px">
                                                {item.kind === 'down' ? (
                                                    <CircleX className="size-4 text-status-down" strokeWidth={2} />
                                                ) : item.kind === 'cert' ? (
                                                    <Lock className="size-4 text-status-pending" strokeWidth={2} />
                                                ) : (
                                                    <CirclePause className="size-4 text-status-stopped" strokeWidth={2} />
                                                )}
                                            </span>
                                            <span className="flex min-w-0 flex-col">
                                                <span className="truncate leading-[18px] font-medium tracking-[-0.01em] text-fg-primary">{item.title}</span>
                                                <span className="flex gap-1 leading-5 tracking-[-0.005em] whitespace-nowrap">
                                                    <span className="text-fg-secondary">{item.line}</span>
                                                    {item.faint ? <span className="truncate text-fg-faint">{item.faint}</span> : null}
                                                </span>
                                            </span>
                                        </a>
                                    ))}
                                </DashTray>

                                <DashTray
                                    icon="monitors-fill"
                                    title={trans('Status page')}
                                    panelClass="gap-2.5 px-[18px] py-3"
                                    meta={
                                        statusPage.url && statusPage.live ? (
                                            <a href={statusPage.url} target="_blank" rel="noopener noreferrer" className="text-fg-tertiary hover:text-fg-secondary">
                                                {statusPageAddress}
                                            </a>
                                        ) : null
                                    }
                                >
                                    {recentIncidents.map((incident) => (
                                        <button
                                            key={incident.id}
                                            type="button"
                                            className="-mx-1.5 cursor-pointer rounded-[6px] px-1.5 text-left hover:bg-surface-hover"
                                            onClick={() => showIncident(incident)}
                                        >
                                            <CardLine as="span" state={incident.resolvedAt ? 'done' : 'running'} label={incident.title} value={incident.resolvedAt ? trans('resolved') : null} />
                                        </button>
                                    ))}
                                    {!statusPage.set ? <p className="text-[13px]/5 text-fg-tertiary">{trans('One public page for your machines and these monitors.')}</p> : null}
                                    <a
                                        href={statusPageHref}
                                        className="-mx-1.5 rounded-[6px] px-1.5 hover:bg-surface-hover"
                                        onClick={(e) => {
                                            e.preventDefault();
                                            router.visit(statusPageHref);
                                        }}
                                    >
                                        <CardLine
                                            as="span"
                                            state="waiting"
                                            label={
                                                statusPage.set
                                                    ? statusPage.shown === 1
                                                        ? trans('1 monitor shown')
                                                        : trans(':count monitors shown', { count: String(statusPage.shown) })
                                                    : trans('No status page yet')
                                            }
                                            value={statusPage.live ? trans('live') : trans('off')}
                                        />
                                    </a>
                                </DashTray>
                            </div>

                            <div className="flex min-h-14 flex-wrap items-center gap-2 px-5 py-3">
                                <SearchWell ref={searchWell} value={search} onValueChange={setSearch} placeholder={trans('Search monitors')} width={300} className="max-sm:w-full!" />
                                <FilterPills value={filter} onValueChange={setFilter} label={trans('Status')} options={pills} />
                                {monitorMachines.length > 1 ? (
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <ToolbarButton icon="filter-fill" label={machineLabel} active={machineFilter !== null} />
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent className="max-h-80 min-w-44 overflow-y-auto font-ui" align="start">
                                            <DropdownMenuItem onSelect={() => setMachineFilter(null)}>{trans('All machines')}</DropdownMenuItem>
                                            <DropdownMenuSeparator />
                                            {monitorMachines.map((machine) => (
                                                <DropdownMenuItem key={machine.id} onSelect={() => setMachineFilter(machine.id)}>
                                                    <BrandLogo name={machine.provider} />
                                                    {machine.name}
                                                </DropdownMenuItem>
                                            ))}
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                ) : null}
                                <span className="min-w-0 flex-1" />
                                {selected.length && canManage ? (
                                    <>
                                        <span className="text-[12px]/4 text-fg-muted">{trans(':count selected', { count: String(selected.length) })}</span>
                                        <DashButton size="sm" label={trans('Check now')} loading={bulkBusy} onClick={() => bulk('check')} />
                                        <DashButton
                                            size="sm"
                                            label={selected.every((m) => m.paused) ? trans('Resume') : trans('Pause')}
                                            disabled={bulkBusy}
                                            onClick={() => bulk(selected.every((m) => m.paused) ? 'resume' : 'pause')}
                                        />
                                    </>
                                ) : (
                                    <span className="text-[12px]/4 text-fg-muted">{planLine}</span>
                                )}
                            </div>

                            <DashTable
                                className="border-t-[0.5px] border-edge-tabs"
                                head={
                                    <>
                                        <DashTh
                                            icon="monitors-fill"
                                            width={262}
                                            first
                                            lead={canManage ? <DashCheckbox value={allPicked} onValueChange={setAllPicked} indeterminate={somePicked} label={trans('Select all')} /> : undefined}
                                        >
                                            {trans('Monitor')}
                                        </DashTh>
                                        <DashTh icon="activity-fill" width={176}>
                                            {trans('Status')}
                                        </DashTh>
                                        <DashTh icon="table-fill" width={212}>
                                            {trans('Last 30 days')}
                                        </DashTh>
                                        <DashTh icon="setup-fill" width={94}>
                                            {trans('Uptime')}
                                        </DashTh>
                                        <DashTh icon="sort-fill" width={110}>
                                            {trans('Response')}
                                        </DashTh>
                                        <DashTh icon="machines-fill" width={128}>
                                            {trans('Machine')}
                                        </DashTh>
                                        <DashTh icon="activity-fill" fill>
                                            {trans('Checked')}
                                        </DashTh>
                                    </>
                                }
                            >
                                {shown.map((monitor) => (
                                    <DashTr key={monitor.id} clickable selected={!!picked[monitor.id]} onClick={() => open(monitor)}>
                                        <DashTd
                                            first
                                            lead={
                                                canManage ? (
                                                    <span onClick={(e) => e.stopPropagation()}>
                                                        <DashCheckbox
                                                            value={!!picked[monitor.id]}
                                                            onValueChange={(on) => setPicked({ ...picked, [monitor.id]: on })}
                                                            label={trans('Select :name', { name: monitor.name })}
                                                        />
                                                    </span>
                                                ) : undefined
                                            }
                                        >
                                            <span className="flex max-w-[200px] min-w-0 items-center gap-2">
                                                {hasLogo(monitor) ? (
                                                    <BrandLogo name={`${monitor.name} ${monitor.service?.name ?? ''} ${monitor.service?.image ?? ''}`} src={monitor.service?.icon} />
                                                ) : (
                                                    <FilledIcon name="globe-fill" className="text-fg-muted" />
                                                )}
                                                <a href={showHref(monitor)} className="shrink-0 font-medium tracking-[-0.01em] text-fg-primary" onClick={(e) => e.preventDefault()}>
                                                    {monitor.name}
                                                </a>
                                                <span className="truncate font-ui-mono text-[11.5px]/4 text-fg-faint">{address(monitor)}</span>
                                            </span>
                                        </DashTd>
                                        <DashTd>
                                            <StatusBadge {...badge(monitor)} />
                                            <span className={cn('max-w-[72px] truncate text-[12px]/4 tracking-[-0.005em]', monitor.status === 'down' ? 'text-status-down' : 'text-fg-tertiary')}>
                                                {statusDetail(monitor)}
                                            </span>
                                        </DashTd>
                                        <DashTd>
                                            <span className="flex items-center gap-0.5" role="img" aria-label={trans(':value over 30 days', { value: percent(monitor.uptime30) })}>
                                                {monitor.days.map((day, i) => (
                                                    <span key={i} className={cn('h-[18px] w-1 shrink-0 rounded-[1.5px]', dayBar(day))} />
                                                ))}
                                            </span>
                                        </DashTd>
                                        <DashTd>
                                            <span className={cn('font-ui-mono text-[12px]/4', uptimeTone(monitor.uptime30))}>{percent(monitor.uptime30)}</span>
                                        </DashTd>
                                        <DashTd>
                                            {monitor.status === 'up' && monitor.responseMs !== null ? (
                                                <span className="font-ui-mono text-[12px]/4 text-fg-secondary">{ms(monitor.responseMs)}</span>
                                            ) : (
                                                <span className="text-[12px]/4 font-medium text-fg-faint">–</span>
                                            )}
                                        </DashTd>
                                        <DashTd>
                                            {monitor.machine ? (
                                                <>
                                                    <BrandLogo name={monitor.machine.provider} />
                                                    <Link
                                                        href={workspacePath(`/machines/${monitor.machine.id}`)}
                                                        className="truncate font-medium tracking-[-0.01em] hover:underline hover:underline-offset-4"
                                                        onClick={(e) => e.stopPropagation()}
                                                    >
                                                        {monitor.machine.name}
                                                    </Link>
                                                </>
                                            ) : (
                                                <span className="font-medium text-fg-faint">–</span>
                                            )}
                                        </DashTd>
                                        <DashTd>
                                            <span className="text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">{trans('every :value', { value: every(monitor.interval) })}</span>
                                            {monitor.mutedUntil ? <span className="text-[12px]/4 text-fg-faint">{trans('muted')}</span> : null}
                                            <span className="min-w-0 flex-1" />
                                            {canManage ? (
                                                <DropdownMenu>
                                                    <DropdownMenuTrigger asChild>
                                                        <button
                                                            type="button"
                                                            className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[6px] text-fg-muted hover:bg-surface-raised hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring) data-[state=open]:bg-surface-raised"
                                                            aria-label={trans('More for :name', { name: monitor.name })}
                                                            onClick={(e) => e.stopPropagation()}
                                                        >
                                                            <Ellipsis className="size-4" />
                                                        </button>
                                                    </DropdownMenuTrigger>
                                                    <DropdownMenuContent className="min-w-48 font-ui" align="end" onClick={(e) => e.stopPropagation()}>
                                                        <DropdownMenuItem disabled={monitor.paused} onSelect={() => checkNow(monitor)}>
                                                            {trans('Check now')}
                                                        </DropdownMenuItem>
                                                        <DropdownMenuItem onSelect={() => edit(monitor)}>{trans('Edit monitor')}</DropdownMenuItem>
                                                        <DropdownMenuItem onSelect={() => setPaused(monitor, !monitor.paused)}>{monitor.paused ? trans('Resume') : trans('Pause')}</DropdownMenuItem>
                                                        <DropdownMenuSeparator />
                                                        {monitor.mutedUntil ? (
                                                            <DropdownMenuItem onSelect={() => unmute(monitor)}>{trans('Unmute alerts')}</DropdownMenuItem>
                                                        ) : (
                                                            (
                                                                [
                                                                    [60, trans('1 hour')],
                                                                    [240, trans('4 hours')],
                                                                    [1440, trans('1 day')],
                                                                ] as const
                                                            ).map(([minutes, label]) => (
                                                                <DropdownMenuItem key={minutes} onSelect={() => mute(monitor, minutes)}>
                                                                    {trans('Mute alerts for :label', { label })}
                                                                </DropdownMenuItem>
                                                            ))
                                                        )}
                                                        <DropdownMenuSeparator />
                                                        <DropdownMenuItem className="text-status-down focus:text-status-down" onSelect={() => setRemoving(monitor)}>
                                                            {trans('Delete monitor')}
                                                        </DropdownMenuItem>
                                                    </DropdownMenuContent>
                                                </DropdownMenu>
                                            ) : null}
                                        </DashTd>
                                    </DashTr>
                                ))}
                            </DashTable>
                            {shown.length === 0 ? <p className="px-5 py-10 text-center text-[13px]/5 text-fg-muted">{trans('Nothing matches.')}</p> : null}
                        </>
                    )
                ) : (
                    <>
                        <div className="flex min-h-14 flex-wrap items-center gap-2 px-5 py-3">
                            <span className="text-[12px]/4 text-fg-muted">{trans('Incidents show on your status page and tell visitors what’s going on.')}</span>
                            <span className="min-w-0 flex-1" />
                            {canManage ? <DashButton icon={Plus} label={trans('Post an incident')} onClick={() => showIncident(null)} /> : null}
                        </div>
                        {incidents.length ? (
                            <DashTable
                                className="border-t-[0.5px] border-edge-tabs"
                                head={
                                    <>
                                        <DashTh icon="activity-fill" width={380} first>
                                            {trans('Incident')}
                                        </DashTh>
                                        <DashTh icon="setup-fill" width={160}>
                                            {trans('Status')}
                                        </DashTh>
                                        <DashTh icon="machines-fill" width={180}>
                                            {trans('Shown on')}
                                        </DashTh>
                                        <DashTh icon="history" fill>
                                            {trans('Started')}
                                        </DashTh>
                                    </>
                                }
                            >
                                {incidents.map((incident) => (
                                    <DashTr key={incident.id} clickable onClick={() => showIncident(incident)}>
                                        <DashTd first>
                                            <span className={cn('size-2 shrink-0 rounded-full', incident.resolvedAt ? 'bg-status-live' : impactDot[incident.impact])} aria-hidden="true" />
                                            <span className="truncate font-medium tracking-[-0.01em] text-fg-primary">{incident.title}</span>
                                        </DashTd>
                                        <DashTd>{incidentStates[incident.state]}</DashTd>
                                        <DashTd>
                                            <span className="truncate">{incident.machine ?? trans('Workspace page')}</span>
                                        </DashTd>
                                        <DashTd>
                                            <span className="text-fg-muted">{now ? relative(incident.startedAt, now) : ''}</span>
                                        </DashTd>
                                    </DashTr>
                                ))}
                            </DashTable>
                        ) : (
                            <p className="border-t-[0.5px] border-edge-tabs px-5 py-16 text-center text-[13px]/5 text-fg-muted">{trans('No incidents in the last 90 days.')}</p>
                        )}
                    </>
                )}
            </div>

            <MonitorDialog open={creating} onOpenChange={setCreating} machines={machines} minInterval={minInterval} />
            <MonitorDialog open={editOpen} onOpenChange={setEditOpen} monitor={editing} machines={machines} minInterval={minInterval} />
            <AlertsDialog open={alertsOpen} onOpenChange={setAlertsOpen} alerts={alerts} />
            <IncidentDialog open={incidentOpen} onOpenChange={setIncidentOpen} incident={incidentShown} machines={machines} canManage={canManage} />
            <Dialog open={removing !== null} onOpenChange={(value) => !value && setRemoving(null)}>
                <DialogContent className="gap-0 p-0 font-ui sm:max-w-md">
                    <div className="flex flex-col gap-1 p-5">
                        <DialogTitle className="text-[15px]/6 font-medium text-fg-primary">{trans('Delete :name?', { name: removing?.name ?? '' })}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">{trans('Its checks and uptime history go with it. Pause it instead to keep them.')}</DialogDescription>
                    </div>
                    <div className="dash-card-footer gap-2">
                        <DashButton label={trans('Cancel')} onClick={() => setRemoving(null)} />
                        <DashButton variant="danger" label={trans('Delete monitor')} loading={removeBusy} onClick={remove} />
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
