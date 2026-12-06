/** resources/js/components/machines/MachineServicesTab.vue */
import { Check, LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import type { ComponentType } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import SearchWell from '@/ui/components/dash/SearchWell';
import ToolbarButton from '@/ui/components/dash/ToolbarButton';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { BuildingService } from '@/ui/components/machines/buildingServices';
import DeployWorkflowsMenu from '@/ui/components/machines/DeployWorkflowsMenu';
import type { ExternalServiceRow } from '@/ui/components/externalServices/externalServices';
import MachineExternalServices from '@/ui/components/externalServices/MachineExternalServices';
import type { DaemonJob } from '@/ui/components/machines/JobLogDialog';
import type { Machine } from '@/ui/components/machines/machines';
import OtherProcessesTable from '@/ui/components/machines/OtherProcessesTable';
import type { OtherProcesses } from '@/ui/components/machines/OtherProcessesTable';
import ServicesTable from '@/ui/components/machines/ServicesTable';
import type { ServiceGroup, ServiceStat } from '@/ui/components/machines/ServicesTable';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { jobReason } from '@/ui/lib/errors';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { jobStatus } from '@/ui/lib/jobStatus';
import type { Tone } from '@/ui/lib/jobStatus';
import { SolarCircleCheck as CircleCheck, SolarCircleSlash as CircleSlash, SolarCircleX as CircleX } from '@/ui/lib/solarIcons';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';

export type ScheduledTask = {
    command: string;
    schedule: string;
    when: string | null;
    user: string | null;
    kind: 'cron' | 'timer';
    source: string;
    description: string | null;
    nextRun: string | null;
    lastRun: string | null;
    service: { key: string; name: string } | null;
    ours: boolean;
};

type JobFilter = 'all' | 'active' | 'done' | 'failed';
type JobSort = 'newest' | 'oldest' | 'service';

type IconComponent = ComponentType<{ className?: string; strokeWidth?: number; 'aria-hidden'?: boolean | 'true' | 'false' }>;

function formatDate(timestamp: number | undefined): string {
    return timestamp ? new Date(timestamp * 1000).toLocaleString() : trans('Not scanned yet');
}

const FAILED_STATES = ['failed', 'refused', 'timed_out', 'cancelled'];

function jobGroup(state: string): Exclude<JobFilter, 'all'> {
    if (state === 'succeeded') return 'done';
    if (FAILED_STATES.includes(state)) return 'failed';

    return 'active';
}

const jobTone: Record<Tone, string> = {
    green: 'text-status-live',
    red: 'text-status-down',
    amber: 'text-status-pending',
    blue: 'text-status-deploying',
    neutral: 'text-fg-faint',
};

function jobIcon(job: DaemonJob): IconComponent {
    const { tone, busy } = jobStatus(job.state);
    if (busy) return LoaderCircle;
    if (tone === 'green') return CircleCheck;
    if (tone === 'red') return CircleX;

    return CircleSlash;
}

function jobDetail(job: DaemonJob): string {
    if (job.error) return job.explanation?.cause ?? jobReason(job.error, '');
    if (job.state === 'succeeded' && job.result?.container) {
        return trans('Container: :container · port :port', {
            container: String(job.result.container ?? ''),
            port: String(job.result.port ?? ''),
        });
    }

    return '';
}

export default function MachineServicesTab({
    machine,
    services,
    building,
    jobs,
    serviceGroups,
    externals = [],
    scheduled,
    deployEnabled,
    deployWorkflows,
    canManage,
    refreshing,
    onRefresh,
    onOpenLog,
}: {
    machine: Machine & {
        serviceStats?: Record<string, ServiceStat>;
        otherProcesses?: OtherProcesses | null;
    };
    services: NonNullable<Machine['inventory']>['services'];
    building: BuildingService[];
    jobs: DaemonJob[];
    serviceGroups: ServiceGroup[];
    externals?: ExternalServiceRow[];
    scheduled: ScheduledTask[];
    deployEnabled: boolean;
    deployWorkflows: { available: boolean; count: number };
    canManage: boolean;
    refreshing: boolean;
    onRefresh?: () => void;
    onOpenLog?: (jobId: string) => void;
}) {
    // Absolute dates use the viewer's time zone, so they are formatted after mount.
    const mounted = useMounted();
    const [jobFilter, setJobFilter] = useState<JobFilter>('all');
    const [jobSearch, setJobSearch] = useState('');
    const [jobSort, setJobSort] = useState<JobSort>('newest');

    const deployJobs = jobs.filter((job) => job.kind !== 'service_exec');

    const jobTabs = (
        [
            ['all', trans('All')],
            ['active', trans('In progress')],
            ['done', trans('Done')],
            ['failed', trans('Failed')],
        ] as const
    ).map(([value, label]) => ({
        value,
        label,
        count: value === 'all' ? deployJobs.length : deployJobs.filter((job) => jobGroup(job.state) === value).length,
    }));

    const jobSortOptions: { value: JobSort; label: string }[] = [
        { value: 'newest', label: trans('Newest') },
        { value: 'oldest', label: trans('Oldest') },
        { value: 'service', label: trans('Service') },
    ];

    const jobSortLabel = jobSortOptions.find((option) => option.value === jobSort)?.label ?? trans('Newest');

    const visibleJobs = (() => {
        const needle = jobSearch.trim().toLowerCase();
        const time = (job: DaemonJob) => (job.createdAt ? Date.parse(job.createdAt) : 0);

        return deployJobs
            .filter((job) => jobFilter === 'all' || jobGroup(job.state) === jobFilter)
            .filter((job) => !needle || (job.service ?? '').toLowerCase().includes(needle))
            .toSorted((a, b) => (jobSort === 'service' ? (a.service ?? '').localeCompare(b.service ?? '') : jobSort === 'oldest' ? time(a) - time(b) : time(b) - time(a)));
    })();

    function serviceUrl(key: string): string {
        return workspacePath(`/machines/${machine.id}/services/${encodeURIComponent(key)}`);
    }

    return (
        <div className="flex flex-col gap-6 px-6 py-4">
            {!deployEnabled ? (
                <div className="dash-card px-[18px] py-3 text-[13px]/5 text-fg-secondary">
                    {trans('Deploys aren’t set up on this panel yet. Services and listening ports still show below.')}
                </div>
            ) : null}

            <section className="flex flex-col gap-3" aria-label={trans('Services')}>
                <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Running and discovered services')}</h2>
                    <span className="grow" />
                    <span className="text-[12px]/4 text-fg-muted">
                        {trans('Last scan: :value', {
                            value: mounted || !machine.inventory?.scanned_at ? formatDate(machine.inventory?.scanned_at) : '',
                        })}
                    </span>
                    <DashButton size="sm" icon="history" label={trans('Scan again')} loading={refreshing} onClick={() => onRefresh?.()} />
                </div>
                {machine.inventory && !machine.inventory.complete ? <p className="text-[13px]/5 text-status-pending">{trans('The last scan was incomplete, so some services may be missing.')}</p> : null}
                {services.length || building.length ? (
                    <ServicesTable
                        services={services}
                        building={building}
                        stats={machine.serviceStats ?? {}}
                        machineId={machine.id!}
                        groups={serviceGroups}
                        canManage={canManage}
                        onOpenLog={(jobId) => onOpenLog?.(jobId)}
                    />
                ) : (
                    <p className="dash-card px-[18px] py-3 text-[13px]/5 text-fg-muted">
                        {machine.inventory ? trans('No named services were found in the last scan.') : trans('Waiting for the daemon’s first discovery scan.')}
                    </p>
                )}
            </section>

            {machine.otherProcesses?.top.length ? <OtherProcessesTable other={machine.otherProcesses} /> : null}

            <MachineExternalServices services={externals} />

            <section id="deployments" className="flex flex-col gap-3" aria-label={trans('Deployments')}>
                <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Deployments')}</h2>
                    <span className="grow" />
                    {deployJobs.length ? (
                        <>
                            <div className="flex gap-0.5 rounded-[7px] border-[0.5px] border-edge-row bg-surface-well p-0.5" role="group" aria-label={trans('Filter by status')}>
                                {jobTabs.map((option) => (
                                    <button
                                        key={option.value}
                                        type="button"
                                        className={cn(
                                            'flex h-[26px] cursor-pointer items-center gap-1.5 rounded-[5px] px-2.5 text-[12.5px]/4 font-medium focus-visible:outline-2 focus-visible:outline-(--ds-ring)',
                                            jobFilter === option.value
                                                ? 'border-[0.5px] border-[#dcdcdc] bg-white text-fg-primary shadow-card dark:border-[#363636] dark:bg-[#262626]'
                                                : 'text-fg-tertiary hover:text-fg-secondary',
                                        )}
                                        aria-pressed={jobFilter === option.value}
                                        onClick={() => setJobFilter(option.value)}
                                    >
                                        {option.label}
                                        <span className="text-fg-faint tabular-nums">{option.count}</span>
                                    </button>
                                ))}
                            </div>
                            <SearchWell value={jobSearch} onValueChange={setJobSearch} placeholder={trans('Search by service')} width={220} />
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <ToolbarButton icon="sort-fill" label={jobSortLabel} />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent className="ds-modal min-w-40 font-ui" align="end">
                                    {jobSortOptions.map((option) => (
                                        <DropdownMenuItem key={option.value} onSelect={() => setJobSort(option.value)}>
                                            {option.label}
                                            {jobSort === option.value ? <Check className="ml-auto size-3.5" /> : null}
                                        </DropdownMenuItem>
                                    ))}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </>
                    ) : null}
                    {canManage && deployWorkflows.count === 0 ? <DeployWorkflowsMenu available={deployWorkflows.available} /> : null}
                </div>
                {visibleJobs.length ? (
                    <ul className="dash-card flex flex-col overflow-hidden">
                        {visibleJobs.map((job) => {
                            const Icon = jobIcon(job);
                            const state = jobStatus(job.state);

                            return (
                                <li key={job.id} className="border-b-[0.5px] border-edge-row last:border-b-0">
                                    <button
                                        type="button"
                                        className="group flex min-h-11 w-full cursor-pointer items-center gap-3 px-[18px] py-2 text-left text-[13px]/5 transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)"
                                        aria-label={
                                            job.service
                                                ? trans('View the log for :service', {
                                                      service: job.service,
                                                  })
                                                : trans('View the log for this deploy')
                                        }
                                        onClick={() => onOpenLog?.(job.id)}
                                    >
                                        <Icon className={cn('size-4 shrink-0', jobTone[state.tone], state.busy && 'animate-spin')} strokeWidth={2} aria-hidden="true" />
                                        <span className="shrink-0 font-medium tracking-[-0.01em] text-fg-primary">{job.service ?? trans('Deploy')}</span>
                                        <span className="min-w-0 truncate text-fg-muted">{jobDetail(job)}</span>
                                        <span className="ml-auto flex shrink-0 items-center gap-3 text-fg-muted tabular-nums">
                                            <span className={cn('hidden sm:inline', jobTone[state.tone])}>{jobStatus(job.state, job.phase, job.progress).label}</span>
                                            <span className="hidden w-24 text-right md:inline" title={mounted && job.createdAt ? new Date(job.createdAt).toLocaleString() : undefined} suppressHydrationWarning>
                                                {timeAgo(job.createdAt)}
                                            </span>
                                            <FilledIcon name="chevron-right" size={14} className="text-fg-faint" />
                                        </span>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                ) : (
                    <p className="dash-card px-[18px] py-3 text-[13px]/5 text-fg-muted">
                        {deployJobs.length ? trans('No deployments match these filters.') : trans('No deployments yet. Deploy a service to start one.')}
                    </p>
                )}
            </section>

            <section id="scheduled" className="flex flex-col gap-3" aria-label={trans('Scheduled tasks')}>
                <div className="flex flex-wrap items-baseline gap-2">
                    <h2 className="text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Scheduled tasks')}</h2>
                    <span className="text-[12px]/4 text-fg-muted">{trans('Cron jobs and systemd timers, from the last scan')}</span>
                </div>
                {scheduled.length ? (
                    <div className="dash-card overflow-hidden">
                        <DashTable
                            head={
                                <>
                                    <DashTh icon="terminal-fill" width={320} first>
                                        {trans('Task')}
                                    </DashTh>
                                    <DashTh icon="history" width={200}>
                                        {trans('Runs')}
                                    </DashTh>
                                    <DashTh icon="user-fill" width={110}>
                                        {trans('As')}
                                    </DashTh>
                                    <DashTh icon="activity-fill" fill className="border-r-0!">
                                        {trans('Last and next')}
                                    </DashTh>
                                </>
                            }
                        >
                            {scheduled.map((task, index) => (
                                <DashTr key={`${task.source}-${task.command}-${index}`}>
                                    <DashTd first height={52}>
                                        <span className="flex min-w-0 flex-col">
                                            <span className="max-w-[420px] truncate font-ui-mono text-[12px]/4 text-fg-primary" title={task.command}>
                                                {task.command}
                                            </span>
                                            <span className="max-w-[420px] truncate text-[12px]/4 text-fg-muted">
                                                {task.description ?? (task.kind === 'timer' ? task.source : task.source.replace(/^crontab:/, trans('crontab of') + ' '))}
                                                {task.service ? (
                                                    <>
                                                        {' · '}
                                                        <Link href={serviceUrl(task.service.key)} className="font-medium text-fg-secondary hover:underline hover:underline-offset-4">
                                                            {task.service.name}
                                                        </Link>
                                                    </>
                                                ) : null}
                                                {task.ours ? ` ${' ' + trans('· set up by ServerOS')}` : null}
                                            </span>
                                        </span>
                                    </DashTd>
                                    <DashTd height={52}>
                                        <span className="flex min-w-0 flex-col">
                                            {task.when ? <span className="first-letter:uppercase">{task.when}</span> : null}
                                            <span className={cn('truncate font-ui-mono text-[11.5px]/4', task.when ? 'text-fg-faint' : 'text-fg-secondary')}>{task.schedule}</span>
                                        </span>
                                    </DashTd>
                                    <DashTd height={52}>{task.user ?? '–'}</DashTd>
                                    <DashTd height={52} className="border-r-0!">
                                        <span className="flex flex-col text-[12px]/4 text-fg-muted" suppressHydrationWarning>
                                            {task.lastRun || task.nextRun ? (
                                                <>
                                                    {task.lastRun ? (
                                                        <span suppressHydrationWarning>
                                                            {trans('Last ran :value', {
                                                                value: timeAgo(task.lastRun),
                                                            })}
                                                        </span>
                                                    ) : null}
                                                    {task.nextRun ? (
                                                        <span suppressHydrationWarning>
                                                            {trans('Next :value', {
                                                                value: timeAgo(task.nextRun),
                                                            })}
                                                        </span>
                                                    ) : null}
                                                </>
                                            ) : (
                                                <span className="text-fg-faint">{task.kind === 'cron' ? trans('Cron doesn’t record runs') : trans('Not scheduled to run')}</span>
                                            )}
                                        </span>
                                    </DashTd>
                                </DashTr>
                            ))}
                        </DashTable>
                    </div>
                ) : (
                    <p className="dash-card px-[18px] py-3 text-[13px]/5 text-fg-muted">
                        {machine.inventory ? trans('No cron jobs or timers were found in the last scan.') : trans('Waiting for the daemon’s first discovery scan.')}
                    </p>
                )}
            </section>
        </div>
    );
}
