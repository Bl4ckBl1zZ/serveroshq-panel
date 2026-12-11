/** resources/js/pages/workspace/Workflows.vue */
import { Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import FilterPills from '@/ui/components/dash/FilterPills';
import SearchWell from '@/ui/components/dash/SearchWell';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { EVENTS } from '@/ui/components/workflows/kinds';
import type { AgentRun, Graph, Options } from '@/ui/components/workflows/kinds';
import TemplatePicker from '@/ui/components/workflows/TemplatePicker';
import type { Template } from '@/ui/components/workflows/TemplatePicker';
import WorkflowPreview from '@/ui/components/workflows/WorkflowPreview';
import PlanLock from '@/ui/components/workspace/PlanLock';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, router, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import workflowsRoutes from '@/ui/routes/workspace/workflows';
import type { Workspace, WorkspaceAccess } from '@/ui/types';

type WorkflowRow = {
    id: number;
    name: string;
    description: string | null;
    enabled: boolean;
    trigger: string;
    rules: Record<string, string | number | null>;
    steps: number;
    lastRun: { state: string; at: string } | null;
    lastRunAt: string | null;
    runs7d: number;
    failed7d: number;
    nextRunAt: string | null;
};

type Approval = {
    id: number;
    workflowId: number;
    workflow: string;
    agent: AgentRun;
    by: string | null;
    at: string;
};

type Props = {
    workspace: Workspace;
    workflows: WorkflowRow[];
    approvals?: Approval[];
    templates: Template[];
    planAllows: boolean;
    preview: { graph: Graph; options: Options } | null;
};

type Group = 'all' | 'deploys' | 'incidents' | 'scheduled' | 'manual';

const triggerIcons: Record<string, FilledIconName> = {
    manual: 'user-fill',
    schedule: 'history',
    webhook: 'globe-fill',
    'git.push': 'branch-fill',
    'deploy.finished': 'update-fill',
    'service.down': 'layers-fill',
    'service.crash_loop': 'layers-fill',
    'monitor.down': 'monitors-fill',
    'monitor.up': 'monitors-fill',
    'machine.offline': 'machines-fill',
    'machine.disk_full': 'database-fill',
    'backup.failed': 'archive',
};

/** The clock, read outside render's purity rules. */
function now(): number {
    return Date.now();
}

function ago(iso: string | null): string {
    if (!iso) return trans('Never');
    const s = Math.max(0, Math.round((now() - new Date(iso).getTime()) / 1000));
    if (s < 60) return trans('just now');
    if (s < 3600) return trans(':count min ago', { count: String(Math.floor(s / 60)) });
    if (s < 86400) return trans(':count h ago', { count: String(Math.floor(s / 3600)) });

    return trans(':count days ago', { count: String(Math.floor(s / 86400)) });
}

function triggerLabel(row: WorkflowRow): string {
    if (row.trigger === 'schedule') {
        const every = row.rules.every;

        return every
            ? every === 'hour'
                ? trans('Every hour')
                : trans(every === 'week' ? 'Every week at :time UTC' : 'Every day at :time UTC', { time: String(row.rules.at ?? '03:00') })
            : trans('On a schedule');
    }

    return EVENTS.find((e) => e.id === row.trigger)?.label ?? row.trigger;
}

export default function Workflows({ workspace, workflows, approvals = [], templates, planAllows, preview }: Props) {
    const page = usePage<{ workspaceAccess: WorkspaceAccess | null }>();
    const canManage = page.props.workspaceAccess?.permissions.includes('manage-machines') ?? false;
    const mounted = useMounted();

    const [picking, setPicking] = useState(false);
    const [creating, setCreating] = useState<string | null>(null);
    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState<Group>('all');

    // ?new opens the templates (Vue's onMounted).
    useEffect(() => {
        if (!new URLSearchParams(window.location.search).has('new') || !canManage || !planAllows || !workflows.length) return;
        const timer = setTimeout(() => setPicking(true), 0);

        return () => clearTimeout(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    function create(key: string): void {
        setCreating(key);
        router.post(
            onWorkspace(workflowsRoutes.store(workspace.slug)).url,
            { template: key },
            {
                onError: (errors) => toast.error(Object.values(errors)[0] ?? trans('Couldn’t create it.')),
                onFinish: () => setCreating(null),
            },
        );
    }

    function showHref(row: WorkflowRow): string {
        return onWorkspace(workflowsRoutes.show({ workspace: workspace.slug, workflow: row.id })).url;
    }

    function approvalHref(row: Approval): string {
        return onWorkspace(workflowsRoutes.show({ workspace: workspace.slug, workflow: row.workflowId }, { query: { run: row.id } })).url;
    }

    const groups: { key: Exclude<Group, 'all'>; label: string; triggers: string[] }[] = [
        { key: 'deploys', label: trans('Deploys'), triggers: ['git.push', 'deploy.finished', 'webhook'] },
        { key: 'incidents', label: trans('Incidents'), triggers: ['service.down', 'service.crash_loop', 'monitor.down', 'monitor.up', 'machine.offline', 'machine.disk_full', 'backup.failed'] },
        { key: 'scheduled', label: trans('Scheduled'), triggers: ['schedule'] },
        { key: 'manual', label: trans('By hand'), triggers: ['manual'] },
    ];

    function groupOf(row: WorkflowRow): Exclude<Group, 'all'> {
        return groups.find((g) => g.triggers.includes(row.trigger))?.key ?? 'manual';
    }

    const pills = [
        { value: 'all' as Group, label: trans('All'), count: workflows.length },
        ...groups.map((g) => ({ value: g.key as Group, label: g.label, count: workflows.filter((w) => groupOf(w) === g.key).length })).filter((pill) => pill.count > 0),
    ];

    const needle = search.trim().toLowerCase();
    const shown = workflows.filter((w) => (filter === 'all' || groupOf(w) === filter) && (!needle || `${w.name} ${w.description ?? ''}`.toLowerCase().includes(needle)));

    const runLook: Record<string, { status: DashStatus; label: string }> = {
        approval: { status: 'pending', label: trans('Waiting for approval') },
        running: { status: 'deploying', label: trans('Running') },
        succeeded: { status: 'live', label: trans('Succeeded') },
        failed: { status: 'down', label: trans('Failed') },
        cancelled: { status: 'stopped', label: trans('Cancelled') },
    };

    return (
        <>
            <Head title={trans('Workflows')} />

            <DashHeader
                crumbs={[{ label: trans('Workflows') }]}
                actions={canManage && planAllows && workflows.length ? <DashButton variant="primary" icon={Plus} label={trans('New workflow')} onClick={() => setPicking(true)} /> : undefined}
            />

            <div className="flex min-h-full flex-col">
                {preview ? (
                    <div className="p-5">
                        <PlanLock locked={!planAllows} feature="Workflows" plan="pro" description={trans('Deploy when CI passes, restart what falls over and tell the team, drawn as steps and run for you.')}>
                            <WorkflowPreview graph={preview.graph} options={preview.options} />
                        </PlanLock>
                    </div>
                ) : !workflows.length ? (
                    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-5 py-12">
                        <div className="flex flex-col items-center text-center">
                            <span className="flex size-10 items-center justify-center rounded-[10px] border-[0.5px] border-edge-control bg-surface-raised text-fg-tertiary shadow-tile" aria-hidden="true">
                                <FilledIcon name="branch-fill" size={20} />
                            </span>
                            <h2 className="mt-4 text-[15px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('Automate what you do by hand')}</h2>
                            <p className="mt-1 max-w-md text-[13px]/5 text-fg-tertiary">
                                {trans('Pick a starting point for how you work. Each one opens ready to use with your machines filled in; change anything you like, and nothing runs until you turn it on.')}
                            </p>
                        </div>
                        <TemplatePicker templates={templates} disabled={!canManage || !planAllows} creating={creating} onPick={create} />
                    </div>
                ) : (
                    <>
                        <div className="flex min-h-14 flex-wrap items-center gap-2 px-5 py-3">
                            <SearchWell value={search} onValueChange={setSearch} placeholder={trans('Search workflows')} width={300} className="max-sm:w-full!" />
                            <FilterPills value={filter} onValueChange={setFilter} label={trans('Show')} options={pills} />
                            <span className="min-w-0 flex-1" />
                            <span className="text-[12px]/4 text-fg-muted">{trans('Deploys, restarts, checks and alerts, run for you when something happens.')}</span>
                        </div>

                        {approvals.length ? (
                            <>
                                <h2 className="border-t-[0.5px] border-edge-tabs px-5 pt-4 pb-2 text-[13px]/5 font-medium text-fg-primary">{trans('Waiting for your approval')}</h2>
                                <DashTable
                                    className="border-t-[0.5px] border-edge-tabs"
                                    head={
                                        <>
                                            <DashTh icon="branch-fill" width={300} first>
                                                {trans('Workflow')}
                                            </DashTh>
                                            <DashTh icon="user-fill" width={220}>
                                                {trans('Asked by')}
                                            </DashTh>
                                            <DashTh icon="activity-fill" width={300}>
                                                {trans('Why')}
                                            </DashTh>
                                            <DashTh icon="history" fill>
                                                {trans('Asked')}
                                            </DashTh>
                                        </>
                                    }
                                >
                                    {approvals.map((a) => (
                                        <DashTr key={a.id} clickable onClick={() => router.visit(approvalHref(a))}>
                                            <DashTd first>
                                                <a href={approvalHref(a)} className="truncate font-medium tracking-[-0.01em] text-fg-primary" onClick={(e) => e.preventDefault()}>
                                                    {a.workflow}
                                                </a>
                                            </DashTd>
                                            <DashTd>
                                                <span className="truncate">{a.agent.name}</span>
                                                {a.by ? <span className="truncate text-[12px]/4 text-fg-faint">{trans('for :name', { name: a.by })}</span> : null}
                                            </DashTd>
                                            <DashTd>
                                                <span className="truncate text-fg-secondary" title={a.agent.reason ?? undefined}>
                                                    {a.agent.reason ?? ''}
                                                </span>
                                            </DashTd>
                                            <DashTd>
                                                <span className="text-[12px]/4 text-fg-tertiary" suppressHydrationWarning>
                                                    {ago(a.at)}
                                                </span>
                                            </DashTd>
                                        </DashTr>
                                    ))}
                                </DashTable>
                                <h2 className="border-t-[0.5px] border-edge-tabs px-5 pt-4 pb-2 text-[13px]/5 font-medium text-fg-primary">{trans('Workflows')}</h2>
                            </>
                        ) : null}

                        <DashTable
                            className="border-t-[0.5px] border-edge-tabs"
                            head={
                                <>
                                    <DashTh icon="branch-fill" width={300} first>
                                        {trans('Workflow')}
                                    </DashTh>
                                    <DashTh icon="activity-fill" width={220}>
                                        {trans('Starts when')}
                                    </DashTh>
                                    <DashTh icon="layers-fill" width={80}>
                                        {trans('Steps')}
                                    </DashTh>
                                    <DashTh icon="history" width={210}>
                                        {trans('Last run')}
                                    </DashTh>
                                    <DashTh icon="table-fill" width={120}>
                                        {trans('Last 7 days')}
                                    </DashTh>
                                    <DashTh icon="setup-fill" fill>
                                        {trans('State')}
                                    </DashTh>
                                </>
                            }
                        >
                            {shown.map((w) => {
                                const look = w.lastRun ? runLook[w.lastRun.state] : undefined;

                                return (
                                    <DashTr key={w.id} clickable onClick={() => router.visit(showHref(w))}>
                                        <DashTd first>
                                            <span className="flex max-w-[164px] min-w-0 flex-col">
                                                <a href={showHref(w)} className="truncate font-medium tracking-[-0.01em] text-fg-primary" onClick={(e) => e.preventDefault()}>
                                                    {w.name}
                                                </a>
                                            </span>
                                            {w.description ? (
                                                <span className="max-w-[96px] truncate text-[12px]/4 text-fg-faint" title={w.description}>
                                                    {w.description}
                                                </span>
                                            ) : null}
                                        </DashTd>
                                        <DashTd>
                                            <FilledIcon name={triggerIcons[w.trigger] ?? 'activity-fill'} className="text-fg-muted" />
                                            <span className="truncate">{triggerLabel(w)}</span>
                                        </DashTd>
                                        <DashTd>
                                            <span className="font-ui-mono text-[12px]/4">{w.steps}</span>
                                        </DashTd>
                                        <DashTd>
                                            {w.lastRun && look ? (
                                                <>
                                                    <StatusBadge status={look.status} label={look.label} />
                                                    <span className="text-[12px]/4 text-fg-tertiary" suppressHydrationWarning>
                                                        {ago(w.lastRun.at)}
                                                    </span>
                                                </>
                                            ) : (
                                                <span className="text-[12px]/4 text-fg-faint" suppressHydrationWarning>
                                                    {w.lastRunAt ? ago(w.lastRunAt) : trans('Never run')}
                                                </span>
                                            )}
                                        </DashTd>
                                        <DashTd>
                                            <span className="font-ui-mono text-[12px]/4">{w.runs7d}</span>
                                            {w.failed7d ? <span className="text-[12px]/4 text-status-down">{trans(':count failed', { count: String(w.failed7d) })}</span> : null}
                                        </DashTd>
                                        <DashTd>
                                            <span
                                                className={cn(
                                                    'inline-flex h-[22px] items-center gap-1.5 rounded-[6px] border px-2 text-[12px]/4 font-medium',
                                                    w.enabled
                                                        ? 'border-[rgb(62_196_109/0.22)] bg-[rgb(62_196_109/0.1)] text-[#23a050] dark:text-[#5fd88a]'
                                                        : 'border-edge-control bg-surface-control text-fg-tertiary',
                                                )}
                                            >
                                                <span className={cn('size-1.5 rounded-full', w.enabled ? 'bg-status-live' : 'bg-status-stopped')} />
                                                {w.enabled ? trans('Active') : trans('Off')}
                                            </span>
                                            {/* The local time: shown once mounted, where the browser's time zone is known. */}
                                            {w.enabled && w.nextRunAt && mounted ? (
                                                <span className="text-[12px]/4 text-fg-faint">
                                                    {trans('next :when', {
                                                        when: new Date(w.nextRunAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
                                                    })}
                                                </span>
                                            ) : null}
                                        </DashTd>
                                    </DashTr>
                                );
                            })}
                        </DashTable>
                        {shown.length === 0 ? <p className="px-5 py-10 text-center text-[13px]/5 text-fg-muted">{trans('Nothing matches.')}</p> : null}
                    </>
                )}
            </div>

            <Dialog open={picking} onOpenChange={setPicking}>
                <DialogContent className="flex max-h-[min(86vh,760px)] flex-col gap-0 overflow-hidden p-0 font-ui sm:max-w-2xl">
                    <div className="flex shrink-0 flex-col gap-1 px-5 pt-5 pb-3">
                        <DialogTitle className="text-[15px]/6 font-medium text-fg-primary">{trans('New workflow')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">{trans('Start from one of these and change anything you like. It stays off until you turn it on.')}</DialogDescription>
                    </div>
                    <div className="flex min-h-0 flex-1 flex-col px-5 pb-5">
                        <TemplatePicker templates={templates} creating={creating} compact onPick={create} />
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
