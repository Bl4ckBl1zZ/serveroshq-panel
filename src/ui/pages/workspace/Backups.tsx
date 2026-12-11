/** resources/js/pages/workspace/Backups.vue */
import { ArrowRight, Check, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import BackupMachinesTable from '@/ui/components/backups/BackupMachinesTable';
import BackupsCards from '@/ui/components/backups/BackupsCards';
import { destinationKind, firstError, post, when } from '@/ui/components/backups/backups';
import type { BackupMachine, BackupRow, BackupService, BackupsSummary, Destination, Restorable, Schedule } from '@/ui/components/backups/backups';
import DestinationsTable from '@/ui/components/backups/DestinationsTable';
import HistoryTable from '@/ui/components/backups/HistoryTable';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTab from '@/ui/components/dash/DashTab';
import DashTabs from '@/ui/components/dash/DashTabs';
import EmptyArt from '@/ui/components/dash/EmptyArt';
import FilterPills from '@/ui/components/dash/FilterPills';
import SearchWell from '@/ui/components/dash/SearchWell';
import ToolbarButton from '@/ui/components/dash/ToolbarButton';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import InputError from '@/ui/components/InputError';
import type { StorageShortcut } from '@/ui/components/integrations/storage';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { Input } from '@/ui/components/ui/input';
import BackupDestinationDialog from '@/ui/components/workspace/BackupDestinationDialog';
import type { BackupDestination } from '@/ui/components/workspace/BackupDestinationDialog';
import ConnectMachineButton from '@/ui/components/workspace/ConnectMachineButton';
import { usePathTab } from '@/ui/composables/usePathTab';
import { useWhenVisible } from '@/ui/composables/useWhenVisible';
import { trans } from '@/ui/lib/i18n';
import { Head, router, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import backupsRoutes from '@/ui/routes/workspace/backups';
import machineBackupsRoutes from '@/ui/routes/workspace/machines/backups';
import type { Workspace, WorkspaceAccess } from '@/ui/types';

type Filter = 'all' | 'covered' | 'uncovered' | 'failed';

type Props = {
    workspace: Workspace;
    machines: BackupMachine[];
    destinations: Destination[];
    summary: BackupsSummary;
    history: BackupRow[];
    storage?: StorageShortcut[];
    keepReleased: boolean;
};

const TABS = ['machines', 'destinations', 'history'] as const;
const RELOAD = ['machines', 'destinations', 'history', 'summary'];

const isCovered = (m: BackupMachine) => m.destinationId !== null && m.schedule !== 'off';

const tests: Record<Filter, (m: BackupMachine) => boolean> = {
    all: () => true,
    covered: isCovered,
    uncovered: (m) => !isCovered(m),
    failed: (m) => m.lastRun?.state === 'failed',
};

export default function Backups({ workspace, machines, destinations, summary, history, storage, keepReleased }: Props) {
    const page = usePage<{ workspaceAccess: WorkspaceAccess | null }>();
    const canManage = page.props.workspaceAccess?.permissions.includes('manage-machines') ?? false;

    const [tab, setTab] = usePathTab(workspacePath('/backups'), TABS, 'machines');

    const tabs: { value: (typeof TABS)[number]; label: string; icon: FilledIconName }[] = [
        { value: 'machines', label: trans('Machines'), icon: 'machines-fill' },
        { value: 'destinations', label: trans('Destinations'), icon: 'database-fill' },
        { value: 'history', label: trans('History'), icon: 'activity-fill' },
    ];

    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState<Filter>('all');
    const [destinationFilter, setDestinationFilter] = useState<number | null>(null);
    const [selected, setSelected] = useState<number[]>([]);

    const pills = [
        { value: 'all' as const, label: trans('All'), count: machines.length },
        { value: 'covered' as const, label: trans('Covered'), count: machines.filter(tests.covered).length },
        { value: 'uncovered' as const, label: trans('Not covered'), count: machines.filter(tests.uncovered).length },
        { value: 'failed' as const, label: trans('Failed'), count: machines.filter(tests.failed).length },
    ];

    const q = search.trim().toLowerCase();
    const visibleMachines = machines
        .filter(tests[filter])
        .filter((m) => destinationFilter === null || m.destinationId === destinationFilter)
        .filter((m) => !q || `${m.name} ${m.ip} ${m.provider ?? ''}`.toLowerCase().includes(q));

    const destinationLabel = destinations.find((d) => d.id === destinationFilter)?.name ?? trans('All destinations');

    const coveredLine = trans(':covered of :total machines are covered.', {
        covered: String(summary.covered),
        total: String(summary.machines),
    });

    const [saving, setSaving] = useState<number | null>(null);

    function saveMachine(machine: BackupMachine, change: { destinationId?: number | null; schedule?: Schedule; keep?: number }): void {
        const destinationId = change.destinationId !== undefined ? change.destinationId : machine.destinationId;
        const schedule =
            change.schedule ?? (destinationId && machine.schedule === 'off' && !machine.destinationId ? 'daily' : destinationId ? machine.schedule : 'off');

        router.put(
            workspacePath(`/machines/${machine.id}/backups`),
            { destination_id: destinationId, schedule, ...(change.keep === undefined ? {} : { keep: change.keep }) },
            {
                preserveScroll: true,
                preserveState: true,
                // How many are kept decides which backups History can restore.
                only: ['machines', 'destinations', 'summary', ...(change.keep === undefined ? [] : ['history'])],
                onStart: () => setSaving(machine.id),
                onFinish: () => setSaving(null),
                onError: (bag: Record<string, string>) => toast.error(`${machine.name}: ${Object.values(bag)[0] ?? trans('That didn’t save.')}`),
            },
        );
    }

    const [running, setRunning] = useState<number[]>([]);

    function refresh(): void {
        router.reload({ only: RELOAD });
    }

    async function runOne(machine: BackupMachine): Promise<number | string> {
        if (machine.unavailable) return machine.unavailable;
        setRunning((current) => [...current, machine.id]);
        try {
            const { ok, data } = await post(onWorkspace(machineBackupsRoutes.run({ workspace: workspace.slug, machine: machine.id })).url);

            return ok ? Number(data.started ?? 0) : firstError(data, trans('The backup could not start.'));
        } catch {
            return trans('Couldn’t reach the panel.');
        } finally {
            setRunning((current) => current.filter((id) => id !== machine.id));
        }
    }

    async function backUp(machine: BackupMachine): Promise<void> {
        const result = await runOne(machine);
        if (typeof result === 'string') {
            toast.error(`${machine.name}: ${result}`);

            return;
        }
        toast.success(
            result === 1
                ? trans('Backing up 1 service on :name.', { name: machine.name })
                : trans('Backing up :count services on :name.', { count: String(result), name: machine.name }),
        );
        refresh();
    }

    const [runningAll, setRunningAll] = useState(false);
    const runTargets = selected.length ? machines.filter((m) => selected.includes(m.id)) : machines.filter((m) => m.destinationId !== null);

    async function backUpAll(): Promise<void> {
        if (runningAll) return;
        const targets = runTargets;
        if (!targets.length) {
            toast.error(trans('Pick a destination for a machine first.'));

            return;
        }
        setRunningAll(true);
        let started = 0;
        const problems: string[] = [];
        try {
            for (const machine of targets) {
                const result = await runOne(machine);
                if (typeof result === 'string') {
                    problems.push(`${machine.name}: ${result}`);
                } else {
                    started++;
                }
            }
        } finally {
            setRunningAll(false);
        }
        if (started) {
            toast.success(started === 1 ? trans('Backing up 1 machine.') : trans('Backing up :count machines.', { count: String(started) }));
        }
        for (const problem of problems.slice(0, 3)) toast.error(problem);
        if (problems.length > 3) {
            toast.error(trans(':count more couldn’t start.', { count: String(problems.length - 3) }));
        }
        setSelected([]);
        refresh();
    }

    const backUpLabel = selected.length > 1 ? trans('Back up :count machines', { count: String(selected.length) }) : trans('Back up now');

    const [dialogOpen, setDialogOpen] = useState(false);
    const [editing, setEditing] = useState<Destination | null>(null);
    const [initialType, setInitialType] = useState<'s3' | 'machine'>('s3');

    function addDestination(type: 's3' | 'machine' = 's3'): void {
        setEditing(null);
        setInitialType(type);
        setDialogOpen(true);
    }

    function editDestination(destination: Destination): void {
        setEditing(destination);
        setDialogOpen(true);
    }

    const [removing, setRemoving] = useState<Destination | null>(null);
    const [confirmingRemove, setConfirmingRemove] = useState(false);
    const [removeProcessing, setRemoveProcessing] = useState(false);

    function askRemove(destination: Destination): void {
        setRemoving(destination);
        setConfirmingRemove(true);
    }

    function removeDestination(): void {
        if (!removing) return;

        router.delete(workspacePath(`/backup-destinations/${removing.id}`), {
            preserveScroll: true,
            onStart: () => setRemoveProcessing(true),
            onFinish: () => setRemoveProcessing(false),
            onSuccess: () => setConfirmingRemove(false),
        });
    }

    function retry(destination: Destination): void {
        router.post(
            workspacePath(`/backup-destinations/${destination.id}/retry`),
            {},
            {
                preserveScroll: true,
                preserveState: true,
                onError: (bag: Record<string, string>) => toast.error(Object.values(bag)[0] ?? trans('That didn’t start.')),
            },
        );
    }

    const dialogMachines = machines.map((m) => ({
        id: m.id,
        name: m.name,
        online: ['online', 'degraded'].includes(m.connection),
    }));

    const [restoring, setRestoring] = useState<Restorable | null>(null);
    const [restoreOpen, setRestoreOpen] = useState(false);
    const [restoreConfirm, setRestoreConfirm] = useState('');
    const [restoreBusy, setRestoreBusy] = useState(false);
    const [restoreError, setRestoreError] = useState<string | null>(null);

    function openRestore(target: Restorable, cannot: string | null): void {
        if (cannot) {
            toast.error(cannot);

            return;
        }
        setRestoring(target);
        setRestoreConfirm('');
        setRestoreError(null);
        setRestoreOpen(true);
    }

    function restoreService(machine: BackupMachine, service: BackupService): void {
        if (!service.last) return;
        openRestore(
            {
                id: service.last.id,
                serviceName: service.last.serviceName,
                label: service.name,
                machine: machine.name,
                createdAt: service.last.createdAt ?? '',
                undo: service.last.trigger === 'pre-restore',
            },
            service.last.cannotRestore,
        );
    }

    function restoreBackup(backup: BackupRow): void {
        openRestore(
            {
                id: backup.id,
                serviceName: backup.serviceName,
                label: backup.serviceLabel,
                machine: backup.machine.name,
                createdAt: backup.createdAt,
                undo: backup.trigger === 'pre-restore',
            },
            backup.cannotRestore,
        );
    }

    async function restore(): Promise<void> {
        const target = restoring;
        if (!target || restoreConfirm !== target.serviceName) return;
        setRestoreBusy(true);
        setRestoreError(null);
        try {
            const { ok, data } = await post(onWorkspace(backupsRoutes.restore({ workspace: workspace.slug, backup: target.id })).url, { confirm: restoreConfirm });
            if (!ok) {
                setRestoreError(firstError(data, trans('The restore could not start.')));

                return;
            }
            setRestoreOpen(false);
            toast.success(trans('Restoring :name on :machine.', { name: target.label, machine: target.machine }));
            refresh();
        } catch {
            setRestoreError(trans('Couldn’t reach the panel.'));
        } finally {
            setRestoreBusy(false);
        }
    }

    const busy =
        history.some((b) => ['queued', 'running'].includes(b.state) || ['queued', 'running'].includes(b.restore?.state ?? '')) ||
        destinations.some((d) => d.status === 'setting_up');
    const busyNow = useRef(busy);
    useEffect(() => {
        busyNow.current = busy;
    });

    const whenVisible = useWhenVisible();

    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let stopped = false;

        function poll(): void {
            clearTimeout(timer);
            if (stopped) return;
            timer = setTimeout(() => whenVisible(() => router.reload({ only: RELOAD, onFinish: poll })), busyNow.current ? 3000 : 15000);
        }

        poll();

        return () => {
            stopped = true;
            clearTimeout(timer);
        };
    }, [whenVisible]);

    const storageStarters = (storage ?? []).map((shortcut) => ({
        key: shortcut.key,
        logo: shortcut.logo,
        title: trans(':provider, set up for you', { provider: shortcut.name }),
        description: shortcut.accounts.length
            ? trans('ServerOS makes a private bucket and a key for it in :account', { account: shortcut.accounts[0].label })
            : trans('Connect an account and ServerOS makes the bucket and its key'),
        href: shortcut.accounts[0]?.href ?? shortcut.connect,
    }));

    const starterKinds: { kind: 's3' | 'machine'; icon: FilledIconName; title: string; description: string; logos: string[] }[] = [
        {
            kind: 's3',
            icon: 'database-fill',
            title: trans('S3 bucket'),
            description: trans('Cloudflare R2, Backblaze B2, AWS, Hetzner or any S3-compatible storage'),
            logos: ['cloudflare', 'backblaze', 'hetzner', 'digitalocean', 'minio'],
        },
        {
            kind: 'machine',
            icon: 'machines-fill',
            title: trans('Another machine'),
            description: trans('A machine you’ve connected, over SFTP'),
            logos: [],
        },
    ];

    return (
        <>
            <Head title={trans('Backups')} />

            <DashHeader
                crumbs={[{ label: trans('Backups') }]}
                actions={
                    machines.length && canManage ? (
                        <>
                            <DashButton icon={Plus} label={trans('Add destination')} onClick={() => addDestination()} />
                            <DashButton variant="primary" label={backUpLabel} loading={runningAll} disabled={!runTargets.length} onClick={() => void backUpAll()} />
                        </>
                    ) : undefined
                }
            />

            {!machines.length ? (
                <div className="flex min-h-full flex-col items-center justify-center gap-5 px-6 py-16 text-center">
                    <EmptyArt kind="drop" />
                    <div className="flex max-w-sm flex-col gap-1">
                        <h1 className="text-[15px]/6 font-medium text-fg-primary">{trans('Nothing to back up yet')}</h1>
                        <p className="text-[13px]/5 text-pretty text-fg-tertiary">
                            {trans('Connect a machine first. Its apps, sites and databases can then be backed up every day.')}
                        </p>
                    </div>
                    <ConnectMachineButton />
                </div>
            ) : (
                <div className="flex min-h-full flex-col">
                    <DashTabs>
                        {tabs.map((option) => (
                            <DashTab key={option.value} label={option.label} icon={option.icon} active={tab === option.value} onClick={() => setTab(option.value)} />
                        ))}
                    </DashTabs>

                    <BackupsCards
                        summary={summary}
                        destinations={destinations}
                        canManage={canManage}
                        onAddDestination={() => addDestination()}
                        onOpenDestinations={() => setTab('destinations')}
                    />

                    {tab === 'machines' ? (
                        <>
                            <div className="flex min-h-14 flex-wrap items-center gap-2 px-5 py-3 lg:flex-nowrap lg:py-0">
                                <SearchWell value={search} onValueChange={setSearch} placeholder={trans('Search machines')} width={300} className="max-sm:w-full!" />
                                <FilterPills value={filter} onValueChange={setFilter} label={trans('Show')} options={pills} />
                                {destinations.length ? (
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <ToolbarButton icon="sliders" label={destinationLabel} active={destinationFilter !== null} />
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="start" className="min-w-52 font-ui">
                                            <DropdownMenuItem onSelect={() => setDestinationFilter(null)}>
                                                <span className="flex-1">{trans('All destinations')}</span>
                                                {destinationFilter === null ? <Check className="size-4" /> : null}
                                            </DropdownMenuItem>
                                            <DropdownMenuSeparator />
                                            {destinations.map((destination) => {
                                                const logo = destinationKind(destination).logo;

                                                return (
                                                    <DropdownMenuItem key={destination.id} onSelect={() => setDestinationFilter(destination.id)}>
                                                        {logo ? <BrandLogo name={logo} size={14} /> : <FilledIcon name="database-fill" size={14} className="text-fg-muted" />}
                                                        <span className="flex-1 truncate">{destination.name}</span>
                                                        {destinationFilter === destination.id ? <Check className="size-4" /> : null}
                                                    </DropdownMenuItem>
                                                );
                                            })}
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                ) : null}
                                <div className="flex-1 max-lg:hidden" />
                                {selected.length ? (
                                    <>
                                        <span className="text-[12.5px]/4 font-medium tracking-[-0.005em] whitespace-nowrap text-fg-secondary">
                                            {trans(':count selected', { count: String(selected.length) })}
                                        </span>
                                        <DashButton label={trans('Clear')} onClick={() => setSelected([])} />
                                        <span className="h-[18px] w-[0.5px] shrink-0 bg-edge-control max-lg:hidden" aria-hidden="true" />
                                    </>
                                ) : null}
                                <span className="shrink-0 text-[12px]/4 whitespace-nowrap text-fg-muted">{coveredLine}</span>
                            </div>

                            {!destinations.length ? (
                                <section className="flex flex-col border-t-[0.5px] border-edge" aria-labelledby="destination-heading">
                                    <div className="flex flex-col gap-0.5 px-5 py-4">
                                        <h2 id="destination-heading" className="text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">
                                            {trans('Where should backups go?')}
                                        </h2>
                                        <p className="text-[13px]/5 text-pretty text-fg-tertiary">
                                            {trans(
                                                'Somewhere off the machine, so a dead disk or a bad deploy doesn’t take them with it. Then pick a schedule for each machine.',
                                            )}
                                        </p>
                                    </div>
                                    {starterKinds.map((option) => (
                                        <button
                                            key={option.kind}
                                            type="button"
                                            className="group flex h-14 w-full items-center gap-3 border-t-[0.5px] border-edge px-5 text-left transition-colors enabled:cursor-pointer enabled:hover:bg-surface-hover disabled:opacity-60"
                                            disabled={!canManage}
                                            onClick={() => addDestination(option.kind)}
                                        >
                                            <FilledIcon name={option.icon} className="text-fg-muted" />
                                            <span className="flex min-w-0 grow flex-col">
                                                <span className="text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{option.title}</span>
                                                <span className="truncate text-[12px]/4 text-fg-tertiary">{option.description}</span>
                                            </span>
                                            {option.logos.length ? (
                                                <span className="hidden items-center gap-2.5 sm:flex" aria-hidden="true">
                                                    {option.logos.map((logo) => (
                                                        <BrandLogo key={logo} name={logo} size={14} />
                                                    ))}
                                                </span>
                                            ) : null}
                                            {canManage ? (
                                                <ArrowRight
                                                    className="size-3.5 shrink-0 text-fg-faint transition-colors group-hover:text-fg-secondary"
                                                    strokeWidth={2}
                                                    aria-hidden="true"
                                                />
                                            ) : null}
                                        </button>
                                    ))}
                                    {storageStarters.map((option) => (
                                        <button
                                            key={option.key}
                                            type="button"
                                            className="group flex h-14 w-full cursor-pointer items-center gap-3 border-t-[0.5px] border-edge px-5 text-left transition-colors hover:bg-surface-hover"
                                            onClick={() => router.visit(workspacePath(option.href))}
                                        >
                                            <BrandLogo name={option.logo} size={16} />
                                            <span className="flex min-w-0 grow flex-col">
                                                <span className="text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{option.title}</span>
                                                <span className="truncate text-[12px]/4 text-fg-tertiary">{option.description}</span>
                                            </span>
                                            <ArrowRight className="size-3.5 shrink-0 text-fg-faint transition-colors group-hover:text-fg-secondary" strokeWidth={2} aria-hidden="true" />
                                        </button>
                                    ))}
                                    {!canManage ? (
                                        <p className="border-t-[0.5px] border-edge px-5 py-3 text-[13px]/5 text-fg-tertiary">{trans('Ask someone who manages machines to add one.')}</p>
                                    ) : null}
                                </section>
                            ) : visibleMachines.length ? (
                                <div className="border-t-[0.5px] border-edge">
                                <BackupMachinesTable
                                    selected={selected}
                                    onSelectedChange={setSelected}
                                    machines={visibleMachines}
                                    destinations={destinations}
                                    canManage={canManage}
                                    saving={saving}
                                    running={running}
                                    keepReleased={keepReleased}
                                    onSave={saveMachine}
                                    onRun={(machine) => void backUp(machine)}
                                    onRestore={restoreService}
                                    onAddDestination={() => addDestination()}
                                />
                                </div>
                            ) : (
                                <p className="border-t-[0.5px] border-edge px-5 py-10 text-center text-[13px]/5 text-fg-muted">{trans('No machines match.')}</p>
                            )}
                        </>
                    ) : tab === 'destinations' ? (
                        <>
                            <div className="flex h-14 items-center gap-2 px-5">
                                <p className="text-[13px]/5 text-fg-tertiary">
                                    {trans('Copies of your apps, sites and databases kept off the machine, in an S3 bucket or on another of your machines.')}
                                </p>
                            </div>
                            {destinations.length ? (
                                <div className="border-t-[0.5px] border-edge">
                                    <DestinationsTable destinations={destinations} canManage={canManage} onEdit={editDestination} onRemove={askRemove} onRetry={retry} />
                                </div>
                            ) : (
                                <div className="flex flex-col items-center gap-3 border-t-[0.5px] border-edge px-5 py-10 text-center">
                                    <p className="text-[13px]/5 text-fg-muted">{trans('No destinations yet.')}</p>
                                    {canManage ? <DashButton icon={Plus} label={trans('Add destination')} onClick={() => addDestination()} /> : null}
                                </div>
                            )}
                        </>
                    ) : (
                        <>
                            <div className="flex h-14 items-center gap-2 px-5">
                                <p className="text-[13px]/5 text-fg-tertiary">{trans('The last 100 backups and restores.')}</p>
                            </div>
                            {history.length ? (
                                <div className="border-t-[0.5px] border-edge">
                                    <HistoryTable history={history} canManage={canManage} onRestore={restoreBackup} />
                                </div>
                            ) : (
                                <p className="border-t-[0.5px] border-edge px-5 py-10 text-center text-[13px]/5 text-fg-muted">
                                    {trans('No backups have run yet. Pick a destination for a machine, then press Back up now or wait for its schedule.')}
                                </p>
                            )}
                        </>
                    )}
                </div>
            )}

            <BackupDestinationDialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                machines={dialogMachines}
                editing={editing as BackupDestination | null}
                initialType={initialType}
                storage={storage ?? []}
            />

            <Dialog open={restoreOpen} onOpenChange={setRestoreOpen}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>
                            {restoring?.undo
                                ? trans('Undo the restore of :serviceName?', { serviceName: String(restoring?.label) })
                                : trans('Restore :serviceName?', { serviceName: String(restoring?.label) })}
                        </DialogTitle>
                        <DialogDescription>
                            {trans(
                                'Its data on :name goes back to how it was :value. Anything written since is replaced. ServerOS takes a snapshot first, so you can undo this from the history.',
                                {
                                    name: String(restoring?.machine ?? ''),
                                    value: restoring ? when(restoring.createdAt, true) : '',
                                },
                            )}
                        </DialogDescription>
                    </DialogHeader>
                    <form
                        className="flex flex-col gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void restore();
                        }}
                    >
                        <div className="grid gap-2">
                            <label htmlFor="restore-confirm" className="text-[13px]/5">
                                {trans('Type')} <span className="font-ui-mono text-fg-primary">{restoring?.serviceName}</span> {trans('to confirm.')}
                            </label>
                            <Input
                                id="restore-confirm"
                                value={restoreConfirm}
                                onChange={(event) => setRestoreConfirm(event.target.value)}
                                autoComplete="off"
                                spellCheck={false}
                                className="font-ui-mono"
                            />
                        </div>
                        <InputError message={restoreError ?? undefined} />
                        <div className="flex justify-end gap-2">
                            <DashButton label={trans('Cancel')} onClick={() => setRestoreOpen(false)} />
                            <DashButton
                                type="submit"
                                variant="danger"
                                label={restoreBusy ? trans('Starting…') : trans('Restore')}
                                loading={restoreBusy}
                                disabled={!restoreBusy && restoreConfirm !== restoring?.serviceName}
                            />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={confirmingRemove} onOpenChange={setConfirmingRemove}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{trans('Remove :name?', { name: String(removing?.name ?? '') })}</DialogTitle>
                        <DialogDescription>
                            {trans('Machines that send backups here stop until you pick another destination for them. Backups already there are left where they are.')}
                        </DialogDescription>
                    </DialogHeader>
                    <form
                        className="flex justify-end gap-2"
                        onSubmit={(event) => {
                            event.preventDefault();
                            removeDestination();
                        }}
                    >
                        <DashButton label={trans('Cancel')} onClick={() => setConfirmingRemove(false)} />
                        <DashButton type="submit" variant="danger" label={trans('Remove destination')} loading={removeProcessing} />
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}
