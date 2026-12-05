/** resources/js/pages/workspace/Updates.vue */
import { Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTab from '@/ui/components/dash/DashTab';
import DashTabs from '@/ui/components/dash/DashTabs';
import EmptyArt from '@/ui/components/dash/EmptyArt';
import FilterPills from '@/ui/components/dash/FilterPills';
import SearchWell from '@/ui/components/dash/SearchWell';
import ToolbarButton from '@/ui/components/dash/ToolbarButton';
import UpdatesDialog from '@/ui/components/machines/UpdatesDialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import ContainerUpdates from '@/ui/components/updates/ContainerUpdates';
import type { ContainerRow } from '@/ui/components/updates/ContainerUpdates';
import MachinesTable from '@/ui/components/updates/MachinesTable';
import PackagesTable from '@/ui/components/updates/PackagesTable';
import RolloutDetailDialog from '@/ui/components/updates/RolloutDetailDialog';
import RolloutDialog from '@/ui/components/updates/RolloutDialog';
import RolloutsTable from '@/ui/components/updates/RolloutsTable';
import UpdatesCards from '@/ui/components/updates/UpdatesCards';
import { sendJson, shortAgo } from '@/ui/components/updates/updates';
import type { Rollout, RolloutDetail, SecuritySummary, TagChoice, UpdatesMachine, UpdatesPackage, UpdatesSummary } from '@/ui/components/updates/updates';
import { useWhenVisible } from '@/ui/composables/useWhenVisible';
import { errorMessage, jobReason } from '@/ui/lib/errors';
import { useMounted, useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, router, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';
import machineUpdatesRoutes from '@/ui/routes/workspace/machines/updates';
import updatesRoutes from '@/ui/routes/workspace/updates';
import type { Workspace, WorkspaceAccess } from '@/ui/types';

type View = 'packages' | 'machines' | 'containers' | 'rollouts';
type Filter = 'all' | 'security' | 'restart' | 'held';

const packageTests: Record<Filter, (p: UpdatesPackage) => boolean> = {
    all: () => true,
    security: (p) => p.security,
    restart: (p) => p.restartAfterInstall,
    held: (p) => p.heldOn.length > 0,
};

const machineTests: Record<Filter, (m: UpdatesMachine) => boolean> = {
    all: () => true,
    security: (m) => m.security > 0,
    restart: (m) => m.rebootRequired || m.staleServices > 0,
    held: (m) => m.held.length > 0,
};

function reload(): void {
    router.reload({ only: ['summary', 'security', 'machines', 'packages', 'checking', 'rollouts', 'rollout'] });
}

type Props = {
    workspace: Workspace;
    summary: UpdatesSummary;
    security: SecuritySummary;
    machines: UpdatesMachine[];
    packages: UpdatesPackage[];
    checking: number[];
    rollouts: Rollout[];
    rollout: RolloutDetail | null;
    tags: TagChoice[];
    containers: ContainerRow[];
    commandsEnabled: boolean;
    view: View | null;
};

export default function Updates(props: Props) {
    const { workspace, summary, security, machines, packages, checking, rollouts, rollout, tags, containers, commandsEnabled } = props;
    const page = usePage<{ workspaceAccess: WorkspaceAccess | null }>();
    const canManage = (page.props.workspaceAccess?.permissions.includes('manage-machines') ?? false) && commandsEnabled;
    // "Checked 5 min ago" reads the clock: only in the browser.
    const mounted = useMounted();

    const [view, setView] = useState<View>(props.view ?? 'packages');
    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState<Filter>('all');
    const [machineId, setMachineId] = useState<number | null>(null);
    const [selected, setSelected] = useState<string[]>([]);

    const byId = new Map(machines.map((machine) => [machine.id, machine]));

    const tabs = [
        { value: 'packages' as const, label: trans('By package'), icon: 'package-fill' as const },
        { value: 'machines' as const, label: trans('By machine'), icon: 'machines-fill' as const },
        { value: 'containers' as const, label: trans('Containers'), icon: 'layers-fill' as const },
        { value: 'rollouts' as const, label: trans('Rollouts'), icon: 'update-fill' as const },
    ];

    const onMachine = machineId === null ? packages : packages.filter((p) => p.machineIds.includes(machineId) || p.heldOn.includes(machineId));

    const count = (key: Filter) => (view === 'machines' ? machines.filter(machineTests[key]).length : onMachine.filter(packageTests[key]).length);
    const pills = [
        { value: 'all' as const, label: trans('All'), count: count('all') },
        { value: 'security' as const, label: trans('Security'), count: count('security') },
        { value: 'restart' as const, label: view === 'machines' ? trans('Restart needed') : trans('Restart after install'), count: count('restart') },
        { value: 'held' as const, label: trans('Held'), count: count('held') },
    ];

    const q = search.trim().toLowerCase();
    const visiblePackages = onMachine.filter(packageTests[filter]).filter((p) => !q || p.name.toLowerCase().includes(q));
    const visibleMachines = machines.filter(machineTests[filter]).filter((m) => !q || `${m.name} ${m.os ?? ''} ${m.ip ?? ''}`.toLowerCase().includes(q));

    const selectedPackages = packages.filter((p) => selected.includes(p.name));
    const rollingOut = selectedPackages.filter((p) => p.machineIds.length > 0);
    const securityPackages = packages.filter((p) => p.security && p.machineIds.length > 0);

    useWatch(packages, (list) => setSelected((current) => current.filter((name) => list.some((p) => p.name === name))));

    const machineLabel = machineId === null ? trans('All machines') : (byId.get(machineId)?.name ?? trans('All machines'));

    const whenVisible = useWhenVisible();
    const busy = checking.length > 0 || rollouts.some((r) => r.state === 'running' || (r.state === 'pending' && !r.scheduledFor));

    useEffect(() => {
        if (!busy) return;
        let timer: ReturnType<typeof setTimeout>;
        const tick = () => {
            whenVisible(reload);
            timer = setTimeout(tick, 4000);
        };
        timer = setTimeout(tick, 4000);

        return () => clearTimeout(timer);
    }, [busy, whenVisible]);

    const [checkingAll, setCheckingAll] = useState(false);
    async function checkAll(): Promise<void> {
        if (checkingAll) return;
        setCheckingAll(true);
        try {
            const { queued } = await sendJson<{ queued: number }>('POST', onWorkspace(updatesRoutes.check(workspace.slug)).url);
            toast.success(
                queued === 1 ? trans('Checking 1 machine. This can take a minute.') : trans('Checking :count machines. This can take a minute.', { count: String(queued) }),
            );
            reload();
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setCheckingAll(false);
        }
    }

    const [rolloutOpenDialog, setRolloutOpenDialog] = useState(false);
    const [rolloutPackages, setRolloutPackages] = useState<UpdatesPackage[]>([]);

    const rollOutLabel = rollingOut.length
        ? rollingOut.length === 1
            ? trans('Roll out 1 package')
            : trans('Roll out :count packages', { count: String(rollingOut.length) })
        : securityPackages.length
          ? trans('Roll out security updates')
          : trans('Roll out');

    function startRollout(): void {
        const chosen = rollingOut.length ? rollingOut : securityPackages;
        setRolloutPackages(chosen);
        if (!chosen.length) return;
        setRolloutOpenDialog(true);
    }

    const [holding, setHolding] = useState(false);
    // followHolds stops once the page is gone, so it never reloads the next one.
    const alive = useRef(true);
    useEffect(() => {
        alive.current = true;

        return () => {
            alive.current = false;
        };
    }, []);
    async function hold(on: boolean): Promise<void> {
        const machineIds = [...new Set(selectedPackages.flatMap((p) => (on ? p.machineIds : p.heldOn)))];
        if (!machineIds.length || holding) return;
        setHolding(true);
        try {
            const result = await sendJson<{
                queued: { machineId: number; machine: string; jobId: string }[];
                skipped: { machine: string; reason: string }[];
            }>('POST', onWorkspace(updatesRoutes.holds(workspace.slug)).url, {
                packages: selectedPackages.map((p) => p.name),
                machines: machineIds,
                hold: on,
            });
            toast.success(
                on
                    ? trans('Holding on :count machines.', { count: String(result.queued.length) })
                    : trans('Letting go on :count machines.', { count: String(result.queued.length) }),
            );
            for (const skip of result.skipped) {
                toast.warning(`${skip.machine}: ${skip.reason}`);
            }
            void followHolds(result.queued);
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setHolding(false);
        }
    }

    async function followHolds(jobs: { machineId: number; machine: string; jobId: string }[]): Promise<void> {
        let waiting = [...jobs];
        for (let round = 0; round < 20 && waiting.length; round++) {
            await new Promise((resolve) => setTimeout(resolve, 2000));
            if (!alive.current) return;
            const next: typeof waiting = [];
            for (const job of waiting) {
                try {
                    const status = await sendJson<{ state: string; error: { message?: string; next_step?: string } | null }>(
                        'GET',
                        onWorkspace(machineUpdatesRoutes.show({ workspace: workspace.slug, machine: job.machineId, job: job.jobId })).url,
                    );
                    if (!alive.current) return;
                    if (['queued', 'running'].includes(status.state)) {
                        next.push(job);
                    } else if (status.state !== 'succeeded') {
                        toast.error(`${job.machine}: ${jobReason(status.error, trans('That didn’t finish.'))}`);
                    }
                } catch {
                    next.push(job);
                }
            }
            waiting = next;
        }
        if (alive.current) reload();
    }

    const [machineDialog, setMachineDialog] = useState<UpdatesMachine | null>(null);
    const [machineDialogOpen, setMachineDialogOpen] = useState(false);
    function openMachine(machine: UpdatesMachine): void {
        if (!canManage) {
            router.visit(workspacePath(`/machines/${machine.id}`));

            return;
        }
        setMachineDialog(machine);
        setMachineDialogOpen(true);
    }
    useWatch(machineDialogOpen, (value) => {
        if (!value) reload();
    });

    const [rolloutId, setRolloutId] = useState<number | null>(null);
    const [rolloutDetailOpen, setRolloutDetailOpen] = useState(false);
    function openRollout(id: number): void {
        setRolloutId(id);
        setRolloutDetailOpen(true);
    }
    function rolloutCreated(created: Rollout): void {
        setSelected([]);
        setView('rollouts');
        reload();
        openRollout(created.id);
    }

    const checkedLine = checking.length
        ? checking.length === 1
            ? trans('Checking 1 machine…')
            : trans('Checking :count machines…', { count: String(checking.length) })
        : summary.newestCheck
          ? mounted
              ? trans('Checked :when', { when: shortAgo(summary.newestCheck) })
              : ''
          : trans('Not checked yet');

    const machinesHref = onWorkspace(machinesRoutes.index(workspace.slug)).url;

    return (
        <>
            <Head title={trans('Updates')} />

            <DashHeader
                crumbs={[{ label: trans('Updates') }]}
                actions={
                    machines.length && canManage ? (
                        <>
                            {view !== 'containers' ? <DashButton icon="update-fill" label={trans('Check all now')} loading={checkingAll} onClick={() => void checkAll()} /> : null}
                            <DashButton variant="primary" label={rollOutLabel} disabled={!rollingOut.length && !securityPackages.length} onClick={startRollout} />
                        </>
                    ) : undefined
                }
            />

            {!machines.length ? (
                <div className="flex min-h-full flex-col items-center justify-center gap-5 px-6 py-16 text-center">
                    <EmptyArt kind="project-graph" />
                    <div className="flex max-w-sm flex-col gap-1">
                        <h1 className="text-[15px]/6 font-medium text-fg-primary">{trans('No machines to update yet')}</h1>
                        <p className="text-[13px]/5 text-pretty text-fg-tertiary">
                            {trans('Connect a machine and its operating system updates show up here, checked about once a day.')}
                        </p>
                    </div>
                    <DashButton icon="machines-fill" label={trans('Go to Machines')} href={machinesHref} />
                </div>
            ) : (
                <div className="flex min-h-full flex-col">
                    <DashTabs>
                        {tabs.map((tab) => (
                            <DashTab
                                key={tab.value}
                                label={tab.label}
                                icon={tab.icon}
                                active={view === tab.value}
                                onClick={() => {
                                    setView(tab.value);
                                    setFilter('all');
                                }}
                            />
                        ))}
                    </DashTabs>

                    <UpdatesCards summary={summary} security={security} rollout={rollout} checking={checking.length} onOpenRollout={openRollout} />

                    {view === 'containers' ? (
                        <ContainerUpdates containers={containers} canManage={canManage} />
                    ) : view === 'rollouts' ? (
                        <>
                            <div className="flex h-14 items-center gap-2 px-5">
                                <p className="text-[13px]/5 text-fg-tertiary">{trans('Updates installed on several machines at once, or a batch at a time.')}</p>
                            </div>
                            {rollouts.length ? (
                                <RolloutsTable className="border-t-[0.5px] border-edge" rollouts={rollouts} onOpen={openRollout} />
                            ) : (
                                <p className="border-t-[0.5px] border-edge px-5 py-10 text-center text-[13px]/5 text-fg-muted">
                                    {canManage ? trans('No rollouts yet. Pick packages under By package, then Roll out.') : trans('No rollouts yet.')}
                                </p>
                            )}
                        </>
                    ) : (
                        <>
                            <div className="flex min-h-14 flex-wrap items-center gap-2 px-5 py-3 lg:flex-nowrap lg:py-0">
                                <SearchWell
                                    value={search}
                                    onValueChange={setSearch}
                                    placeholder={view === 'packages' ? trans('Search packages') : trans('Search machines')}
                                    width={300}
                                    className="max-sm:w-full!"
                                />
                                <FilterPills value={filter} onValueChange={setFilter} label={trans('Show')} options={pills} />
                                {view === 'packages' ? (
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <ToolbarButton icon="sliders" label={machineLabel} active={machineId !== null} />
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="start" className="min-w-52 font-ui">
                                            <DropdownMenuItem onSelect={() => setMachineId(null)}>
                                                <span className="flex-1">{trans('All machines')}</span>
                                                {machineId === null ? <Check className="size-4 text-fg-secondary" /> : null}
                                            </DropdownMenuItem>
                                            <DropdownMenuSeparator />
                                            {machines.map((machine) => (
                                                <DropdownMenuItem key={machine.id} onSelect={() => setMachineId(machine.id)}>
                                                    <BrandLogo name={machine.provider} size={14} />
                                                    <span className="flex-1 truncate">{machine.name}</span>
                                                    <span className="font-ui-mono text-[11.5px] text-fg-faint">{machine.updates}</span>
                                                    {machineId === machine.id ? <Check className="size-4 text-fg-secondary" /> : null}
                                                </DropdownMenuItem>
                                            ))}
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                ) : null}
                                <div className="flex-1 max-lg:hidden" />
                                {canManage && view === 'packages' && selected.length ? (
                                    <div className="flex items-center gap-2">
                                        <span className="text-[12.5px]/4 font-medium tracking-[-0.005em] whitespace-nowrap text-fg-secondary">
                                            {trans(':count selected', { count: String(selected.length) })}
                                        </span>
                                        {rollingOut.length ? <DashButton label={trans('Hold')} disabled={holding} onClick={() => void hold(true)} /> : null}
                                        {selectedPackages.some((p) => p.heldOn.length) ? <DashButton label={trans('Let go')} disabled={holding} onClick={() => void hold(false)} /> : null}
                                        <DashButton label={trans('Clear')} onClick={() => setSelected([])} />
                                    </div>
                                ) : null}
                                {canManage && view === 'packages' && selected.length ? (
                                    <span className="h-[18px] w-[0.5px] shrink-0 bg-edge-control max-lg:hidden" aria-hidden="true" />
                                ) : null}
                                <span className={cn('shrink-0 text-[12px]/4 whitespace-nowrap', checking.length ? 'text-status-deploying' : 'text-fg-muted')} role="status">
                                    {checkedLine}
                                </span>
                            </div>

                            {view === 'packages' ? (
                                <>
                                    {visiblePackages.length ? (
                                        <PackagesTable
                                            selected={selected}
                                            onSelectedChange={setSelected}
                                            className="border-t-[0.5px] border-edge"
                                            packages={visiblePackages}
                                            machines={machines}
                                            canManage={canManage}
                                        />
                                    ) : (
                                        <p className="border-t-[0.5px] border-edge px-5 py-10 text-center text-[13px]/5 text-fg-muted">
                                            {!packages.length
                                                ? summary.checkedAt
                                                    ? trans('Nothing to update. Every machine checked is up to date.')
                                                    : trans('No machine has been checked yet. Checks run on their own about once a day, or check all now.')
                                                : trans('No packages match.')}
                                        </p>
                                    )}
                                    {machines.some((m) => !m.complete && m.updates) ? (
                                        <p className="px-5 py-4 text-[12px]/4 text-fg-muted">
                                            {trans(
                                                'Some machines run an older daemon that only lists the first few dozen updates. Update it with sudo serverosd update to see them all.',
                                            )}
                                        </p>
                                    ) : null}
                                </>
                            ) : visibleMachines.length ? (
                                <MachinesTable className="border-t-[0.5px] border-edge" machines={visibleMachines} checking={checking} onOpen={openMachine} />
                            ) : (
                                <p className="border-t-[0.5px] border-edge px-5 py-10 text-center text-[13px]/5 text-fg-muted">{trans('No machines match.')}</p>
                            )}
                        </>
                    )}
                </div>
            )}

            <RolloutDialog open={rolloutOpenDialog} onOpenChange={setRolloutOpenDialog} packages={rolloutPackages} machines={machines} tags={tags} onCreated={rolloutCreated} />
            <RolloutDetailDialog open={rolloutDetailOpen} onOpenChange={setRolloutDetailOpen} rolloutId={rolloutId} canManage={canManage} onChanged={reload} />
            {machineDialog ? (
                <UpdatesDialog open={machineDialogOpen} onOpenChange={setMachineDialogOpen} machineId={machineDialog.id} machineName={machineDialog.name} />
            ) : null}
        </>
    );
}
