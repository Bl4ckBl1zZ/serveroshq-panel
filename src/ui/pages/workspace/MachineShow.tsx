/** resources/js/pages/workspace/MachineShow.vue */
import { Ellipsis, Plus } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTab from '@/ui/components/dash/DashTab';
import DashTabs from '@/ui/components/dash/DashTabs';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import type { ImportPlatform } from '@/ui/components/imports/types';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import type { MachineCloudServer } from '@/ui/components/integrations/integrations';
import type { MachineTailnet } from '@/ui/components/integrations/tailscale';
import MachineAccessTab from '@/ui/components/machines/access/MachineAccessTab';
import type { MachineAccess } from '@/ui/components/machines/access/access';
import { buildingServices as findBuilding } from '@/ui/components/machines/buildingServices';
import type { BuildingService } from '@/ui/components/machines/buildingServices';
import FileBrowser from '@/ui/components/machines/FileBrowser';
import type { FilePlace } from '@/ui/components/machines/FileBrowser';
import FirewallPanel from '@/ui/components/machines/FirewallPanel';
import JobLogDialog from '@/ui/components/machines/JobLogDialog';
import type { DaemonJob } from '@/ui/components/machines/JobLogDialog';
import MachineBackupsTab from '@/ui/components/machines/MachineBackupsTab';
import MachineConsole from '@/ui/components/machines/MachineConsole';
import { systemName } from '@/ui/components/machines/machineFormat';
import MachineIssues from '@/ui/components/machines/MachineIssues';
import MachineOverview from '@/ui/components/machines/MachineOverview';
import type { MachineLive, MachineOverviewData, MachineTraffic, UsagePoint } from '@/ui/components/machines/MachineOverview';
import { environmentLabels } from '@/ui/components/machines/machines';
import type { Machine } from '@/ui/components/machines/machines';
import MachineServicesTab from '@/ui/components/machines/MachineServicesTab';
import type { ScheduledTask } from '@/ui/components/machines/MachineServicesTab';
import MachineUpdatesTab from '@/ui/components/machines/MachineUpdatesTab';
import type { MachineExternals } from '@/ui/components/externalServices/externalServices';
import MachineReadme from '@/ui/components/machines/readme/MachineReadme';
import type { MachineReadmeData } from '@/ui/components/machines/readme/readme';
import SecurityScan from '@/ui/components/machines/SecurityScan';
import MachineServerActions from '@/ui/components/machines/server/MachineServerActions';
import type { MachineServerActionsHandle, ServerAction } from '@/ui/components/machines/server/MachineServerActions';
import type { OtherProcesses, ServiceStat } from '@/ui/components/machines/serviceFormat';
import type { ServiceGroup } from '@/ui/components/machines/ServicesTable';
import UpdatesDialog from '@/ui/components/machines/UpdatesDialog';
import MaintenanceBanner from '@/ui/components/maintenance/MaintenanceBanner';
import MaintenanceDialog from '@/ui/components/maintenance/MaintenanceDialog';
import PlannedMaintenance from '@/ui/components/maintenance/PlannedMaintenance';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/ui/components/ui/tooltip';
import type { ServiceTemplate } from '@/ui/components/workspace/DeployServiceDialog';
import { usePathTab } from '@/ui/composables/usePathTab';
import { useUpgradeLink } from '@/ui/composables/useUpgradeLink';
import { useWhenVisible } from '@/ui/composables/useWhenVisible';
import { describe, errorMessage } from '@/ui/lib/errors';
import type { HealthIssue } from '@/ui/lib/healthIssues';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';
import projectsRoutes from '@/ui/routes/workspace/projects';
import type { Workspace, WorkspaceAccess } from '@/ui/types';

const DeployServiceDialog = lazy(() => import('@/ui/components/workspace/DeployServiceDialog'));

type MachineWithStats = Machine & {
    serviceStats?: Record<string, ServiceStat>;
    otherProcesses?: OtherProcesses | null;
};

type Props = {
    workspace: Workspace;
    machine: MachineWithStats;
    jobs: DaemonJob[];
    deployEnabled: boolean;
    deployWorkflows: { available: boolean; count: number };
    templates?: ServiceTemplate[];
    serviceGroups: ServiceGroup[];
    externalServices?: MachineExternals;
    scheduled: ScheduledTask[];
    recent: UsagePoint[];
    day: UsagePoint[];
    live: MachineLive;
    traffic: MachineTraffic | null;
    overview: MachineOverviewData;
    range: string;
    history?: UsagePoint[];
    files: { places: FilePlace[]; maxWrite: number; maxRead: number };
    consoleLock: {
        twoFactorEnabled: boolean;
        authenticator: boolean;
        passkey: boolean;
        unlockedUntil: string | null;
        minutes: number;
    };
    issues?: HealthIssue[];
    access?: MachineAccess;
    defaultTab?: 'overview' | 'readme';
    readme?: MachineReadmeData;
    cloudServer?: MachineCloudServer | null;
    dockerCleanup: boolean;
    tailnet?: MachineTailnet | null;
    importPlatform?: ImportPlatform | null;
};

type TabKey = 'overview' | 'readme' | 'services' | 'system-updates' | 'backups' | 'firewall' | 'access' | 'terminal';

const ALIASES: Record<string, TabKey> = {
    scheduled: 'services',
    deployments: 'services',
    usage: 'overview',
    specs: 'overview',
    ports: 'firewall',
    files: 'terminal',
};

const TAB_VALUES = [
    'overview',
    'readme',
    'services',
    'system-updates',
    'backups',
    'firewall',
    'access',
    'terminal',
    'scheduled',
    'deployments',
    'usage',
    'specs',
    'ports',
    'files',
] as const;

const READING_EVERY = 60_000;

/** Services a remove job started on in the last ten minutes (Vue read the clock in a computed too). */
function removingKeysOf(jobs: DaemonJob[]): Set<string> {
    const now = Date.now();

    return new Set(
        jobs
            .filter(
                (job) =>
                    job.kind === 'service_remove' &&
                    !!job.service &&
                    ['queued', 'accepted', 'running', 'succeeded'].includes(job.state) &&
                    now - new Date(job.createdAt ?? 0).getTime() < 10 * 60_000,
            )
            .map((job) => job.service as string),
    );
}

export default function MachineShow(props: Props) {
    const {
        workspace,
        machine,
        jobs,
        deployEnabled,
        deployWorkflows,
        templates,
        serviceGroups,
        externalServices,
        scheduled,
        day,
        live,
        traffic,
        overview,
        range,
        history,
        files,
        consoleLock,
        issues,
        access,
        defaultTab,
        readme,
        cloudServer,
        dockerCleanup,
        tailnet,
        importPlatform,
    } = props;

    const page = usePage<{ workspaceAccess: WorkspaceAccess | null }>();
    const serverActions = useRef<MachineServerActionsHandle | null>(null);

    function serverAction(action: ServerAction): void {
        serverActions.current?.open(action);
    }
    const upgrade = useUpgradeLink();

    const canManage = page.props.workspaceAccess?.permissions.includes('manage-machines') ?? false;
    const online = machine.connection === 'online' || machine.connection === 'degraded';

    const slug = workspace.slug;
    const machineBase = onWorkspace(
        machinesRoutes.show({
            workspace: slug,
            machine: machine.id!,
        }),
    ).url;
    const importUrl = onWorkspace(
        projectsRoutes.index(slug, {
            query: { import: importPlatform ?? 'dokploy', machine: machine.id! },
        }),
    ).url;
    const importName = importPlatform === 'coolify' ? 'Coolify' : 'Dokploy';
    const machinesUrl = onWorkspace(machinesRoutes.index(slug)).url;
    const settingsUrl = onWorkspace(
        machinesRoutes.settings({
            workspace: slug,
            machine: machine.id!,
        }),
    ).url;

    const [tab, setTab] = usePathTab(machineBase, TAB_VALUES, defaultTab ?? 'overview');

    const current: TabKey = ALIASES[tab] ?? (tab as TabKey);

    const tabs: { key: TabKey; label: string; icon: FilledIconName }[] = [
        { key: 'overview', label: trans('Overview'), icon: 'monitors-fill' },
        { key: 'readme', label: trans('Readme'), icon: 'docs-fill' },
        { key: 'services', label: trans('Services'), icon: 'layers-fill' },
        {
            key: 'system-updates',
            label: trans('Updates'),
            icon: 'update-fill',
        },
        { key: 'backups', label: trans('Backups'), icon: 'activity-fill' },
        { key: 'firewall', label: trans('Firewall'), icon: 'settings-fill' },
        { key: 'access', label: trans('Access'), icon: 'key-fill' },
        { key: 'terminal', label: trans('Terminal'), icon: 'terminal-fill' },
    ];

    function go(key: TabKey | 'updates'): void {
        setTab(key === 'updates' ? 'system-updates' : key);
        // DashTabs doesn't pass attributes through, so the tab bar is found by its class.
        document.querySelector('main .machine-tabs')?.scrollIntoView({
            block: 'nearest',
        });
    }

    // An old address (/scheduled, /usage...) lands on the tab that holds it now.
    useEffect(() => {
        const target = ALIASES[tab];
        if (!target) return;
        const anchor = tab === 'deployments' || tab === 'scheduled';
        setTab(target);
        if (anchor) {
            requestAnimationFrame(() => document.getElementById(tab)?.scrollIntoView({ block: 'start' }));
        }
    }, [tab, setTab]);

    const status: { status: DashStatus; label: string } = (() => {
        if (machine.maintenance) return { status: 'pending', label: trans('In maintenance') };
        if (machine.setup)
            return {
                status: 'deploying',
                label: {
                    connecting: trans('Connecting'),
                    discovering: trans('Discovering'),
                    securing: trans('Securing'),
                }[machine.setup],
            };
        switch (machine.connection) {
            case 'online':
            case 'demo':
                return { status: 'live', label: trans('Live') };
            case 'degraded':
                return { status: 'pending', label: trans('Delayed') };
            case 'connecting':
                return { status: 'deploying', label: trans('Connecting') };
            default:
                return { status: 'down', label: trans('Offline') };
        }
    })();

    const regionCode = machine.region ?? machine.facts?.hosting?.region ?? null;
    const chips = [
        { key: 'env', label: environmentLabels[machine.environment] },
        {
            key: 'provider',
            label: [machine.provider === 'Other' ? trans('Other') : machine.provider, regionCode].filter(Boolean).join(' · '),
            logo: machine.provider,
        },
        { key: 'os', label: systemName(machine, true) },
    ].filter((chip): chip is { key: string; label: string; logo?: string } => Boolean(chip.label));

    const consoleContainers = (machine.inventory?.services ?? [])
        .filter((service) => service.key.startsWith('docker:') && !service.hidden)
        .map((service) => ({
            key: service.key,
            name: service.label ?? service.app ?? service.found ?? service.name,
        }));

    const removingKeys = removingKeysOf(jobs);
    const listedServices = (machine.inventory?.services ?? []).filter((service) => !removingKeys.has(service.key));
    const building: BuildingService[] = findBuilding(jobs, machine.inventory?.services ?? [], machine.inventory?.scanned_at);
    const visibleServiceCount = listedServices.filter((service) => !service.hidden).length;

    const hasPlan = workspace.billing.plan !== null || workspace.billing.selfHosted === true;
    const canDeploy = canManage && deployEnabled && online && hasPlan;
    const deployBlocked: string | null = (() => {
        if (!hasPlan) return 'plan';
        if (!canManage) return trans('You need permission to manage machines to deploy here.');
        if (!deployEnabled) return trans('Deploys aren’t set up on this panel yet.');
        if (!online) return trans('The machine is offline.');

        return null;
    })();

    const deployTemplates = templates ?? [];
    // ?deploy=, ?job= and ?console open things on arrival (Vue did it on mount; the page URL carries the query on the server too).
    const [arrival] = useState(() => new URL(page.url, 'http://localhost').searchParams);
    const openDeploy = arrival.has('deploy') && canDeploy;
    const [showDeploy, setShowDeploy] = useState(openDeploy);
    const [deployTemplate] = useState<string | null>(openDeploy ? arrival.get('deploy') || null : null);
    const [scanning, setScanning] = useState(false);
    const [updatesOpen, setUpdatesOpen] = useState(false);
    const [maintenanceOpen, setMaintenanceOpen] = useState(false);
    const [metric, setMetric] = useState<'cpu' | 'mem' | 'disk'>('cpu');
    const [deployTipOpen, setDeployTipOpen] = useState(false);

    const [logJobId, setLogJobId] = useState<string | null>(arrival.get('job') || null);
    const [logOpen, setLogOpen] = useState(!!arrival.get('job'));
    const logJob = jobs.find((job) => job.id === logJobId) ?? null;

    function openLog(jobId: string): void {
        setLogJobId(jobId);
        setLogOpen(true);
    }

    function onRetried(jobId: string): void {
        setLogJobId(jobId);
        refresh();
    }

    function openLibraryFromLog(): void {
        setLogOpen(false);
        setShowDeploy(true);
    }

    function onDeployed(): void {
        setTab('services');
        refresh();
    }

    const [loadingHistory, setLoadingHistory] = useState(false);

    function loadHistory(next: string): void {
        router.get(
            window.location.pathname,
            { range: next },
            {
                only: ['history', 'range'],
                preserveState: true,
                preserveScroll: true,
                replace: true,
                onStart: () => setLoadingHistory(true),
                onFinish: () => setLoadingHistory(false),
            },
        );
    }

    function refresh(): void {
        router.reload({ only: ['machine', 'jobs', 'overview'] });
    }

    const removeInFlight = jobs.some((job) => job.kind === 'service_remove' && ['queued', 'accepted', 'running'].includes(job.state));
    useEffect(() => {
        if (!removeInFlight) return;
        const removePoll = setInterval(() => router.reload({ only: ['machine', 'jobs', 'overview'] }), 1500);

        return () => clearInterval(removePoll);
    }, [removeInFlight]);

    const [refreshing, setRefreshing] = useState(false);
    const refreshTries = useRef(0);
    const refreshPoll = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const unmounted = useRef(false);

    const jobsMoving = jobs.some((job) => ['queued', 'accepted', 'running'].includes(job.state));

    // What the timers and the scan check read: the props and state of the latest render.
    const latest = useRef({ machine, current, online, jobsMoving, range, history, refreshing, loadingHistory });
    useEffect(() => {
        latest.current = { machine, current, online, jobsMoving, range, history, refreshing, loadingHistory };
    });

    function reloadOnce(): Promise<MachineWithStats | null> {
        return new Promise((resolve) => {
            let seen: MachineWithStats | null = null;
            router.reload({
                only: ['machine', 'jobs'],
                onSuccess: (next) => {
                    seen = (next.props as unknown as Props).machine ?? null;
                },
                onFinish: () => resolve(seen),
            });
        });
    }

    async function refreshNow(): Promise<void> {
        if (latest.current.refreshing || !machine.id) return;
        setRefreshing(true);
        latest.current.refreshing = true;
        const before = machine.inventory?.scanned_at ?? null;

        let note: string | null = null;
        try {
            const response = await fetch(
                onWorkspace(
                    machinesRoutes.refresh({
                        workspace: slug,
                        machine: machine.id,
                    }),
                ).url,
                {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                        Accept: 'application/json',
                        'X-CSRF-TOKEN': document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '',
                    },
                },
            );
            const json = await response.json().catch(() => ({}));
            note = response.ok ? (json.note ?? null) : describe(response.status, json);
        } catch (cause) {
            note = errorMessage(cause);
        }

        const done = (): void => {
            setRefreshing(false);
            latest.current.refreshing = false;
        };

        if (unmounted.current) return;
        if (note) {
            await reloadOnce();
            if (unmounted.current) return;
            done();
            toast.error(note);

            return;
        }

        refreshTries.current = 0;
        const check = async () => {
            if (unmounted.current) return;
            const fresh = (await reloadOnce()) ?? latest.current.machine;
            if (unmounted.current) return;
            if ((fresh.inventory?.scanned_at ?? null) !== before) {
                done();
                toast.success(trans('Services are up to date.'));
            } else if (++refreshTries.current >= 22) {
                done();
                toast.error(trans('The scan is taking a while. It’ll show up here when it’s done.'));
            } else {
                refreshPoll.current = setTimeout(check, 2000);
            }
        };
        refreshPoll.current = setTimeout(check, 1500);
    }

    const whenVisible = useWhenVisible();

    const ticks = useRef(0);
    const readingSeenAt = useRef(0);
    const readingMoved = useRef(false);
    useWatch(live?.at, () => {
        readingSeenAt.current = Date.now();
        readingMoved.current = true;
    });
    useWatch(current, (key) => {
        if (key !== 'overview') return;
        readingSeenAt.current = Date.now();
        readingMoved.current = false;
    });

    useEffect(() => {
        unmounted.current = false;
        readingSeenAt.current = Date.now();

        function readingDue(): boolean {
            const waited = Date.now() - readingSeenAt.current;
            if (!latest.current.online || waited > 2 * READING_EVERY) return ticks.current % 6 === 0;

            return !readingMoved.current || waited >= READING_EVERY - 5_000;
        }

        function tick(): void {
            const state = latest.current;
            ticks.current += 1;
            const only = new Set<string>();
            if (state.current === 'overview' && readingDue()) {
                only.add('live');
                only.add('traffic');
            }
            if (state.jobsMoving || ticks.current % 3 === 0) {
                ['machine', 'jobs', 'overview'].forEach((key) => only.add(key));
            }
            if (ticks.current % 12 === 0 && state.current === 'overview') {
                only.add('day');
                if (state.range !== '24h' && state.history) only.add('history');
            }
            if (only.size && !state.refreshing && !state.loadingHistory) {
                router.reload({ only: [...only] });
            }
        }

        function catchUp(): void {
            ticks.current = 0;
            router.reload({
                only: ['machine', 'jobs', 'overview', 'live', 'traffic', 'day'],
            });
        }

        const refreshTimer = setInterval(() => {
            if (document.visibilityState === 'visible') tick();
            else whenVisible(catchUp);
        }, 5000);

        if (arrival.has('console')) setTab('terminal');
        if (arrival.get('job')) setTab('services');

        return () => {
            unmounted.current = true;
            clearTimeout(refreshPoll.current);
            clearInterval(refreshTimer);
        };
        // Once on mount, like Vue's onMounted.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return (
        <>
            <Head title={machine.name} />

            <DashHeader
                crumbs={[
                    { label: trans('Machines'), href: machinesUrl },
                    {
                        label: machine.name,
                        logo: machine.iconUrl ? undefined : machine.provider,
                        image: machine.iconUrl,
                        href: current === 'access' || current === 'readme' ? machineBase : undefined,
                    },
                    ...(current === 'access' ? [{ label: trans('Access') }] : []),
                    ...(current === 'readme' ? [{ label: trans('Readme') }] : []),
                ]}
                actions={
                    <>
                        {machine.id ? (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <DashButton icon={Ellipsis} aria-label={trans('More actions')} title={trans('More actions')} />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent className="ds-modal min-w-52 font-ui" align="end">
                                    <DropdownMenuItem onSelect={() => void refreshNow()}>
                                        <FilledIcon name="history" />
                                        {trans('Scan services again')}
                                    </DropdownMenuItem>
                                    {canManage ? (
                                        <>
                                            <DropdownMenuItem onSelect={() => setScanning(true)}>
                                                <FilledIcon name="lock-fill" />
                                                {trans('Security scan')}
                                            </DropdownMenuItem>
                                            {machine.uid ? (
                                                <DropdownMenuItem onSelect={() => setUpdatesOpen(true)}>
                                                    <FilledIcon name="update-fill" />
                                                    {trans('System updates')}
                                                </DropdownMenuItem>
                                            ) : null}
                                            <DropdownMenuItem onSelect={() => setMaintenanceOpen(true)}>
                                                <FilledIcon name="sliders" />
                                                {trans('Maintenance')}
                                            </DropdownMenuItem>
                                        </>
                                    ) : null}
                                    {canManage && cloudServer ? (
                                        <>
                                            <DropdownMenuSeparator />
                                            {cloudServer.can.includes('resize') ? (
                                                <DropdownMenuItem onSelect={() => serverAction('resize')}>
                                                    <FilledIcon name="layers" />
                                                    {trans('Resize')}
                                                </DropdownMenuItem>
                                            ) : null}
                                            {cloudServer.can.includes('snapshots') ? (
                                                <DropdownMenuItem onSelect={() => serverAction('snapshots')}>
                                                    <FilledIcon name="archive" />
                                                    {trans('Snapshots')}
                                                </DropdownMenuItem>
                                            ) : null}
                                            {cloudServer.can.includes('power') ? (
                                                <>
                                                    <DropdownMenuItem onSelect={() => serverAction('reboot')}>
                                                        <FilledIcon name="history" />
                                                        {trans('Restart through :provider', {
                                                            provider: cloudServer.integration.name,
                                                        })}
                                                    </DropdownMenuItem>
                                                    <DropdownMenuItem onSelect={() => serverAction('power_cycle')}>
                                                        <FilledIcon name="activity-fill" />
                                                        {trans('Power cycle')}
                                                    </DropdownMenuItem>
                                                </>
                                            ) : null}
                                            {cloudServer.can.includes('delete_servers') ? (
                                                <DropdownMenuItem className="text-status-down" onSelect={() => serverAction('delete')}>
                                                    <FilledIcon name="box" />
                                                    {trans('Delete :provider server', {
                                                        provider: cloudServer.integration.name,
                                                    })}
                                                </DropdownMenuItem>
                                            ) : null}
                                        </>
                                    ) : null}
                                    {canManage && tailnet ? (
                                        <>
                                            <DropdownMenuSeparator />
                                            <DropdownMenuItem asChild>
                                                <Link href={`${settingsUrl}#tailscale`}>
                                                    <FilledIcon name="globe-fill" />
                                                    {tailnet.device ? trans('Remove from tailnet') : trans('Add to tailnet')}
                                                </Link>
                                            </DropdownMenuItem>
                                        </>
                                    ) : null}
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem asChild>
                                        <Link href={settingsUrl}>
                                            <FilledIcon name="settings-fill" />
                                            {trans('Settings')}
                                        </Link>
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        ) : null}
                        <TooltipProvider delayDuration={100}>
                            {/* Radix has no `disabled`: the tooltip stays shut while deploys are open. */}
                            <Tooltip open={deployBlocked === null ? false : deployTipOpen} onOpenChange={setDeployTipOpen}>
                                <TooltipTrigger asChild>
                                    <span className="inline-flex" tabIndex={deployBlocked === null ? undefined : 0}>
                                        <DashButton variant="primary" icon={Plus} label={trans('Deploy service')} disabled={!canDeploy} onClick={() => setShowDeploy(true)} />
                                    </span>
                                </TooltipTrigger>
                                <TooltipContent side="bottom" align="end" className="max-w-64 px-3 py-2 text-left text-[13px]/5">
                                    {deployBlocked !== 'plan' ? deployBlocked : trans('Your plan has ended, so deploys are paused. Everything already running keeps running.')}
                                    {deployBlocked === 'plan' && upgrade ? (
                                        <Link href={upgrade.href} className="mt-1 block font-semibold underline underline-offset-2">
                                            {trans('Resubscribe in Billing')}
                                        </Link>
                                    ) : null}
                                </TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                    </>
                }
            />

            <div className="flex min-h-full flex-col">
                <div className="flex flex-wrap items-center gap-3 px-6 pt-5 pb-4">
                    {machine.iconUrl ? <img src={machine.iconUrl} alt="" className="size-7 shrink-0 rounded-[7px] border-[0.5px] border-edge-card object-cover" /> : null}
                    <h1 className="min-w-0 truncate text-[20px]/7 font-medium tracking-[-0.02em] text-fg-primary">{machine.name}</h1>
                    <StatusBadge status={status.status} label={status.label} />
                    <span className="grow" />
                    {chips.map((chip) => (
                        <span
                            key={chip.key}
                            className="flex h-[26px] items-center gap-1.5 rounded-full border-[0.5px] border-[#dcdcdc] bg-[#f4f4f4] px-2.5 text-[12px]/4 font-medium tracking-[-0.005em] whitespace-nowrap text-fg-secondary dark:border-[#303030] dark:bg-[#202020]"
                        >
                            {chip.logo ? <BrandLogo name={chip.logo} size={12} /> : null}
                            {chip.label}
                        </span>
                    ))}
                </div>

                <DashTabs className="machine-tabs">
                    {tabs.map((item) => (
                        <span key={item.key} className="relative">
                            <DashTab label={item.label} icon={item.icon} active={current === item.key} onClick={() => go(item.key)} />
                            {item.key === 'system-updates' && overview.updates.count ? (
                                <span
                                    className="pointer-events-none absolute top-[11.5px] left-[20.5px] size-[9px] rounded-full border-[1.5px] border-surface-main bg-status-deploying"
                                    aria-label={trans(':count updates waiting', {
                                        count: String(overview.updates.count),
                                    })}
                                />
                            ) : null}
                        </span>
                    ))}
                    {machine.id ? <DashTab label={trans('Settings')} icon="settings-fill" href={settingsUrl} /> : null}
                </DashTabs>

                {current === 'overview' ? (
                    <MachineOverview
                        metric={metric}
                        onMetricChange={setMetric}
                        className="grow"
                        machine={machine}
                        workspaceSlug={workspace.slug}
                        live={live}
                        traffic={traffic}
                        day={day}
                        history={history}
                        range={range}
                        loadingRange={loadingHistory}
                        overview={overview}
                        services={visibleServiceCount}
                        canManage={canManage}
                        online={online}
                        onTab={go}
                        cloudServer={canManage ? cloudServer : null}
                        tailnet={canManage ? tailnet : null}
                        settingsUrl={settingsUrl}
                        dockerCleanup={dockerCleanup}
                        onRange={loadHistory}
                        onServer={serverAction}
                        notices={
                            <>
                                {machine.maintenance && machine.id ? (
                                    <MaintenanceBanner
                                        until={machine.maintenance.until}
                                        reason={machine.maintenance.reason}
                                        endUrl={workspacePath(`/machines/${machine.id}/maintenance`)}
                                        canManage={canManage}
                                    />
                                ) : null}
                                {issues?.length ? <MachineIssues issues={issues} /> : null}
                                {importPlatform && machine.id ? (
                                    <div className="dash-card flex flex-wrap items-center justify-between gap-3 px-[18px] py-3" data-test="import-notice">
                                        <p className="text-[13px]/5 text-fg-secondary">
                                            {trans(
                                                ':platform runs on this machine. ServerOS can read its projects and preview what each one becomes here. Nothing on the machine changes yet.',
                                                { platform: importName },
                                            )}
                                        </p>
                                        <DashButton icon="download" label={trans('Import from :platform', { platform: importName })} href={importUrl} />
                                    </div>
                                ) : null}
                                {machine.id && machine.plannedMaintenance?.length ? (
                                    <PlannedMaintenance machineId={machine.id} windows={machine.plannedMaintenance} canManage={canManage} />
                                ) : null}
                                {machine.connection === 'offline' || machine.connection === 'connecting' ? (
                                    <p className="dash-card px-[18px] py-3 text-[13px]/5 text-fg-secondary">
                                        {machine.connection === 'offline'
                                            ? trans('The daemon is offline. This page shows what it last reported; reconnect it to deploy or get fresh readings.')
                                            : trans('The daemon is connecting. Readings show up here once it reports in.')}
                                    </p>
                                ) : null}
                            </>
                        }
                    />
                ) : current === 'readme' && machine.id ? (
                    <MachineReadme
                        className="grow"
                        readme={readme}
                        machineId={machine.id}
                        machineName={machine.name}
                        workspaceSlug={workspace.slug}
                        canManage={canManage}
                        externals={externalServices}
                        onUpdates={() => setUpdatesOpen(true)}
                    />
                ) : current === 'services' ? (
                    <MachineServicesTab
                        machine={machine}
                        services={listedServices}
                        building={building}
                        jobs={jobs}
                        serviceGroups={serviceGroups}
                        externals={externalServices?.linked ?? []}
                        scheduled={scheduled}
                        deployEnabled={deployEnabled}
                        deployWorkflows={deployWorkflows}
                        canManage={canManage}
                        refreshing={refreshing}
                        onRefresh={() => void refreshNow()}
                        onOpenLog={openLog}
                    />
                ) : current === 'system-updates' && machine.id ? (
                    <MachineUpdatesTab
                        machineId={machine.id}
                        updates={overview.updates}
                        canManage={canManage}
                        connected={!!machine.uid}
                        onReview={() => setUpdatesOpen(true)}
                        onScan={() => setScanning(true)}
                    />
                ) : current === 'backups' && machine.id ? (
                    <MachineBackupsTab
                        machineId={machine.id}
                        workspaceSlug={workspace.slug}
                        backup={overview.backup}
                        backups={overview.backups}
                        canManage={canManage}
                        onChanged={refresh}
                    />
                ) : current === 'firewall' && machine.id ? (
                    <div className="px-6 py-4">
                        <FirewallPanel
                            machineId={machine.id}
                            machineName={machine.name}
                            firewall={machine.firewall ?? null}
                            warnings={machine.inventory?.warnings ?? []}
                            canManage={canManage}
                            online={online}
                        />
                    </div>
                ) : current === 'access' && machine.id && access ? (
                    <MachineAccessTab
                        className="grow"
                        access={access}
                        workspaceSlug={workspace.slug}
                        workspaceName={workspace.name}
                        machineId={machine.id}
                        machineName={machine.name}
                        onTab={go}
                    />
                ) : current === 'terminal' ? (
                    <div className="flex flex-col gap-6 px-6 py-4">
                        {canManage ? (
                            <MachineConsole inline machineId={machine.id ?? 0} machineName={machine.name} containers={consoleContainers} jobs={jobs} consoleLock={consoleLock} />
                        ) : (
                            <p className="dash-card px-[18px] py-3 text-[13px]/5 text-fg-muted">{trans('The terminal needs permission to manage machines.')}</p>
                        )}
                        <section className="flex flex-col gap-3" aria-label={trans('Files')}>
                            <h2 className="text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Files')}</h2>
                            <FileBrowser
                                machineId={machine.id ?? 0}
                                places={files.places}
                                maxWrite={files.maxWrite}
                                maxRead={files.maxRead}
                                consoleLock={consoleLock}
                                available={canManage && deployEnabled && online}
                                emptyHint="ServerOS can open the folders of services it deployed or adopted, and there aren’t any on this machine yet. Deploy or adopt a service to browse its files here."
                            />
                        </section>
                    </div>
                ) : null}
            </div>

            <Dialog open={scanning} onOpenChange={setScanning}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-xl">
                    <DialogHeader>
                        <DialogTitle>{trans('Security scan')}</DialogTitle>
                        <DialogDescription>
                            {trans('What the daemon sees on :name: ports open to the internet, waiting security updates, services and the system.', { name: machine.name })}
                        </DialogDescription>
                    </DialogHeader>
                    {scanning && machine.id ? <SecurityScan machineId={machine.id} /> : null}
                </DialogContent>
            </Dialog>
            {machine.id && canManage ? <UpdatesDialog open={updatesOpen} onOpenChange={setUpdatesOpen} machineId={machine.id} machineName={machine.name} /> : null}
            {machine.id ? (
                <JobLogDialog
                    open={logOpen}
                    onOpenChange={setLogOpen}
                    job={logJob}
                    machineId={machine.id}
                    canManage={canManage}
                    onRetried={onRetried}
                    onChanged={refresh}
                    onOpenLibrary={openLibraryFromLog}
                />
            ) : null}
            {machine.id ? (
                <Suspense fallback={null}>
                    <DeployServiceDialog open={showDeploy} onOpenChange={setShowDeploy} templates={deployTemplates} machineId={machine.id} startWith={deployTemplate} onDeployed={onDeployed} />
                </Suspense>
            ) : null}
            {machine.id ? <MaintenanceDialog open={maintenanceOpen} onOpenChange={setMaintenanceOpen} machineId={machine.id} machineName={machine.name} /> : null}
            {machine.id && canManage && cloudServer ? <MachineServerActions ref={serverActions} machine={{ id: machine.id, name: machine.name }} cloud={cloudServer} /> : null}
        </>
    );
}
