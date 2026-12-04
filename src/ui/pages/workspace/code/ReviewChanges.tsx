/** resources/js/pages/workspace/code/ReviewChanges.vue */
import { useState } from 'react';
import ChangeRow from '@/ui/components/code/ChangeRow';
import type { PlanChange } from '@/ui/components/code/ChangeRow';
import CheckMark from '@/ui/components/code/CheckMark';
import CodeDiff from '@/ui/components/code/CodeDiff';
import RailSection from '@/ui/components/code/RailSection';
import type { CodeRepository } from '@/ui/components/code/RepositoryForm';
import type { DiffLine } from '@/ui/components/code/yaml';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTab from '@/ui/components/dash/DashTab';
import DashTabs from '@/ui/components/dash/DashTabs';
import DashTray from '@/ui/components/dash/DashTray';
import EmptyArt from '@/ui/components/dash/EmptyArt';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/ui/components/ui/tooltip';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import codeRoutes from '@/ui/routes/workspace/code';
import machinesRoutes from '@/ui/routes/workspace/machines';
import type { Workspace } from '@/ui/types';

type Tab = 'changes' | 'files' | 'checks';

type Review = {
    author: string;
    state: 'approved' | 'changes_requested' | 'commented';
    at: string | null;
};

type Check = {
    name: string;
    state: 'success' | 'failure' | 'pending' | 'neutral';
    url: string | null;
};

type Props = {
    workspace: Workspace;
    repository: CodeRepository | null;
    github: {
        enabled: boolean;
        connected: boolean;
        account: string | null;
        connectUrl: string | null;
    };
    pullRequests: {
        number: number;
        title: string;
        author: string | null;
        draft: boolean;
        updated: string | null;
    }[];
    pullRequest: {
        number: number;
        title: string;
        url: string;
        author: string | null;
        draft: boolean;
        from: string;
        to: string;
        commit: string;
        commitUrl: string;
        updated: string | null;
        files: {
            path: string;
            status: string;
            additions: number;
            deletions: number;
            lines: DiffLine[];
        }[];
        reviews: Review[] | null;
        checks: Check[] | null;
        changes: PlanChange[];
        unreadable: string[];
        machines: {
            id: number;
            name: string;
            provider: string | null;
            changes: number;
        }[];
    } | null;
    error: string | null;
};

export default function ReviewChanges({ workspace, repository, github, pullRequests, pullRequest, error }: Props) {
    const [tab, setTab] = useState<Tab>('changes');
    const [opened, setOpened] = useState<string[]>(
        () =>
            pullRequest?.changes
                .filter((change) => change.op === 'change')
                .slice(0, 1)
                .map((change) => change.id) ?? [],
    );

    const codeHref = onWorkspace(codeRoutes.index(workspace.slug)).url;
    const changes = pullRequest?.changes ?? [];
    const figures = [
        {
            label: trans('To add'),
            value: changes.filter((change) => change.op === 'add').length,
            tone: 'text-status-live',
        },
        {
            label: trans('To change'),
            value: changes.filter((change) => change.op === 'change').length,
            tone: 'text-[#c27c12] dark:text-[#f5a833]',
        },
        {
            label: trans('To remove'),
            value: changes.filter((change) => change.op === 'remove').length,
            tone: 'text-status-down',
        },
        {
            label: trans('Machines'),
            value: pullRequest?.machines.length ?? 0,
            tone: 'text-fg-primary',
        },
    ];
    const allOpen = changes.length > 0 && changes.every((change) => opened.includes(change.id));
    const highlighted = new Set(tab === 'changes' ? changes.filter((change) => opened.includes(change.id)).map((change) => change.machine?.id) : []);
    const status: { status: DashStatus; label: string } | null = (() => {
        const pull = pullRequest;

        if (!pull) return null;
        if (pull.draft) return { status: 'stopped', label: trans('Draft') };

        const reviews = pull.reviews ?? [];

        if (reviews.some((review) => review.state === 'changes_requested')) return { status: 'down', label: trans('Changes requested') };
        if (reviews.some((review) => review.state === 'approved')) return { status: 'live', label: trans('Approved') };

        return { status: 'pending', label: trans('Waiting for review') };
    })();
    const passed = pullRequest?.checks?.filter((check) => check.state === 'success').length ?? 0;
    const crumbs = [{ label: trans('Code'), href: codeHref }, { label: trans('Changes') }];
    const where = repository?.folder ? `${repository.folder}/` : trans('the repository root');

    function toggle(id: string): void {
        setOpened(opened.includes(id) ? opened.filter((entry) => entry !== id) : [...opened, id]);
    }

    function toggleAll(): void {
        setOpened(allOpen ? [] : changes.map((change) => change.id));
    }

    function machineHref(id: number): string {
        return onWorkspace(machinesRoutes.show({ workspace: workspace.slug, machine: id })).url;
    }

    function pullHref(number: number): string {
        return onWorkspace(codeRoutes.changes(workspace.slug, { query: { pull: number } })).url;
    }

    function reviewLabel(review: Review): string {
        return review.state === 'approved'
            ? trans('Approved by :name', { name: review.author })
            : review.state === 'changes_requested'
              ? trans('Changes requested by :name', { name: review.author })
              : trans('Commented by :name', { name: review.author });
    }

    function retry(): void {
        router.reload();
    }

    return (
        <>
            <Head title={trans('Review changes')} />

            <DashHeader
                crumbs={crumbs}
                actions={
                    pullRequest ? (
                        <>
                            <DashButton href={pullRequest.url} external>
                                <BrandLogo name="github" size={16} />
                                {trans('View on GitHub')}
                            </DashButton>
                            <TooltipProvider delayDuration={100}>
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        <span className="inline-flex" tabIndex={0}>
                                            <DashButton
                                                variant="primary"
                                                label={
                                                    changes.length === 1
                                                        ? trans('Apply 1 change')
                                                        : trans('Apply :count changes', {
                                                              count: String(changes.length),
                                                          })
                                                }
                                                disabled
                                            />
                                        </span>
                                    </TooltipTrigger>
                                    <TooltipContent side="bottom" align="end" className="max-w-64 px-3 py-2 text-left text-[13px]/5">
                                        {trans('ServerOS can’t apply changes from code yet. Make them in the panel for now.')}
                                    </TooltipContent>
                                </Tooltip>
                            </TooltipProvider>
                        </>
                    ) : undefined
                }
            />

            {!pullRequest ? (
                <div className="flex min-h-full flex-col items-center justify-center gap-5 px-6 py-16 text-center">
                    <EmptyArt kind="project-graph" />
                    <div className="flex max-w-sm flex-col gap-1">
                        {!github.connected ? (
                            <>
                                <h1 className="text-[15px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('Connect GitHub first')}</h1>
                                <p className="text-[13px]/5 text-fg-tertiary">{trans('Review changes reads the open pull requests on the repository your workspace’s code goes to.')}</p>
                            </>
                        ) : !repository ? (
                            <>
                                <h1 className="text-[15px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('Pick a repository first')}</h1>
                                <p className="text-[13px]/5 text-fg-tertiary">{trans('Choose where your workspace’s code goes on the Code page. Open pull requests that change those files show up here.')}</p>
                            </>
                        ) : error ? (
                            <>
                                <h1 className="text-[15px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('Couldn’t read the pull requests')}</h1>
                                <p className="text-[13px]/5 text-fg-tertiary">{error}</p>
                            </>
                        ) : (
                            <>
                                <h1 className="text-[15px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('No pull requests to review')}</h1>
                                <p className="text-[13px]/5 text-fg-tertiary">{trans('Open pull requests on :repo that change the files in :folder show up here.', { repo: repository.repo, folder: where })}</p>
                            </>
                        )}
                    </div>
                    <div className="flex items-center gap-2">
                        {!github.connected && github.connectUrl ? (
                            <>
                                <DashButton href={codeHref} label={trans('Go to Code')} />
                                <a href={github.connectUrl} className="dash-button dash-button--primary">
                                    {trans('Connect GitHub')}
                                </a>
                            </>
                        ) : repository && error ? (
                            <>
                                <DashButton href={repository.url} external>
                                    <BrandLogo name="github" size={16} />
                                    {trans('View on GitHub')}
                                </DashButton>
                                <DashButton variant="primary" label={trans('Try again')} onClick={retry} />
                            </>
                        ) : (
                            <DashButton variant="primary" href={codeHref} label={trans('Go to Code')} />
                        )}
                    </div>
                </div>
            ) : (
                <div className="flex min-h-full flex-col xl:h-full">
                    <div className="flex shrink-0 flex-wrap items-center gap-3 px-6 pt-5 pb-4">
                        <h1 className="min-w-0 text-[20px]/7 font-medium tracking-[-0.4px] text-fg-primary">{pullRequest.title}</h1>
                        {status ? <StatusBadge status={status.status} label={status.label} /> : null}
                        <span className="grow" />
                        {repository ? (
                            <span className="flex h-[26px] items-center rounded-full border-[0.5px] border-edge-strong bg-surface-raised px-2.5 text-[12px]/4 font-medium tracking-[-0.005em] text-fg-secondary dark:border-[#303030]">
                                {repository.repo}
                            </span>
                        ) : null}
                        <span className="flex h-[26px] items-center gap-1.5 rounded-full border-[0.5px] border-edge-strong bg-surface-raised px-2.5 text-[12px]/4 font-medium tracking-[-0.005em] text-fg-secondary dark:border-[#303030]">
                            <BrandLogo name="github" size={12} />
                            {pullRequest.author
                                ? trans('#:number by :author', {
                                      number: String(pullRequest.number),
                                      author: pullRequest.author,
                                  })
                                : '#' + pullRequest.number}
                        </span>
                        <span className="flex h-[26px] items-center rounded-full border-[0.5px] border-edge-strong bg-surface-raised px-2.5 font-ui-mono text-[12px]/4 tracking-[-0.005em] text-fg-secondary dark:border-[#303030]">
                            {pullRequest.from} → {pullRequest.to}
                        </span>
                    </div>

                    <DashTabs>
                        <DashTab label={trans('Changes')} icon="layers-fill" active={tab === 'changes'} onClick={() => setTab('changes')} />
                        <DashTab label={trans('Files')} icon="code-fill" active={tab === 'files'} onClick={() => setTab('files')} />
                        {pullRequest.checks !== null ? <DashTab label={trans('Checks')} icon="setup-fill" active={tab === 'checks'} onClick={() => setTab('checks')} /> : null}
                    </DashTabs>

                    <div className="flex flex-col xl:min-h-0 xl:flex-1 xl:flex-row">
                        <div className="flex flex-col gap-3 px-6 py-4 xl:min-w-0 xl:flex-1 xl:overflow-y-auto">
                            {tab === 'changes' ? (
                                <>
                                    <DashTray
                                        icon="file-fill"
                                        title={trans('Plan')}
                                        panelClass="gap-3 px-[18px] pt-3 pb-3.5"
                                        meta={
                                            <span className="flex items-center gap-[9px] tracking-normal text-fg-tertiary">
                                                {trans('from')}
                                                <a href={pullRequest.commitUrl} target="_blank" rel="noopener" className="font-ui-mono text-[12px]/5 text-fg-secondary transition-colors duration-150 hover:text-fg-primary">
                                                    {pullRequest.commit}
                                                </a>
                                                {pullRequest.updated ? <span suppressHydrationWarning>{timeAgo(pullRequest.updated)}</span> : null}
                                            </span>
                                        }
                                    >
                                        <div className="grid grid-cols-2 gap-y-3 sm:flex">
                                            {figures.map((figure, index) => (
                                                <div key={figure.label} className={cn('flex flex-1 flex-col gap-0.5', index === 0 ? 'pr-4' : 'px-4 sm:border-l-[0.5px] sm:border-edge-tabs')}>
                                                    <span className="text-[12px]/4 text-fg-tertiary">{figure.label}</span>
                                                    <span className={cn('text-[20px]/7 font-medium', figure.tone)}>{figure.value}</span>
                                                </div>
                                            ))}
                                        </div>
                                        {pullRequest.unreadable.map((file) => (
                                            <p key={file} className="flex items-center gap-2 text-[12px]/4 text-[#c27c12] dark:text-[#f5a833]">
                                                <FilledIcon name="info-fill" className="shrink-0" />
                                                {trans('Couldn’t read :file as YAML, so it’s not in the plan.', { file })}
                                            </p>
                                        ))}
                                    </DashTray>

                                    <DashTray
                                        icon="branch-fill"
                                        title={trans('Changes')}
                                        panelClass="pt-3"
                                        meta={<span className="tracking-normal text-fg-tertiary">{changes.length}</span>}
                                        actions={
                                            changes.length ? (
                                                <button type="button" className="text-[12px]/4 font-medium text-fg-secondary transition-colors duration-150 hover:text-fg-primary" onClick={toggleAll}>
                                                    {allOpen ? trans('Collapse all') : trans('Expand all')}
                                                </button>
                                            ) : undefined
                                        }
                                    >
                                        {changes.map((change) => (
                                            <ChangeRow key={change.id} change={change} open={opened.includes(change.id)} onToggle={() => toggle(change.id)} />
                                        ))}
                                        {!changes.length ? <p className="border-t-[0.5px] border-edge-tabs px-[18px] py-4 text-[13px]/5 text-fg-tertiary">{trans('These files match what runs now, so nothing would change.')}</p> : null}
                                    </DashTray>
                                </>
                            ) : tab === 'files' ? (
                                pullRequest.files.map((file) => (
                                    <CodeDiff key={file.path} file={file.path} lines={file.lines} additions={file.additions} deletions={file.deletions}>
                                        {!file.lines.length ? (
                                            <p className="px-3 py-2.5 font-ui text-[12px]/4 text-fg-tertiary">
                                                {file.status === 'removed' ? trans('This pull request deletes the file.') : trans('GitHub didn’t send a diff for this file. See it on GitHub.')}
                                            </p>
                                        ) : null}
                                    </CodeDiff>
                                ))
                            ) : pullRequest.checks ? (
                                <DashTray
                                    icon="setup-fill"
                                    title={trans('Checks')}
                                    panelClass="pt-3"
                                    meta={pullRequest.checks.length ? <span className="tracking-normal text-fg-tertiary">{pullRequest.checks.length}</span> : null}
                                >
                                    {pullRequest.checks.map((check, index) =>
                                        check.url ? (
                                            <a key={check.name + index} href={check.url} target="_blank" rel="noopener" className="flex items-start gap-3 border-t-[0.5px] border-edge-tabs px-[18px] py-3">
                                                <CheckMark state={check.state} />
                                                <span className="text-[13px]/5 font-medium text-fg-primary">{check.name}</span>
                                            </a>
                                        ) : (
                                            <div key={check.name + index} className="flex items-start gap-3 border-t-[0.5px] border-edge-tabs px-[18px] py-3">
                                                <CheckMark state={check.state} />
                                                <span className="text-[13px]/5 font-medium text-fg-primary">{check.name}</span>
                                            </div>
                                        ),
                                    )}
                                    {!pullRequest.checks.length ? <p className="border-t-[0.5px] border-edge-tabs px-[18px] py-4 text-[13px]/5 text-fg-tertiary">{trans('No checks ran on this commit.')}</p> : null}
                                </DashTray>
                            ) : null}
                        </div>

                        <aside className="flex shrink-0 flex-col border-t-[0.5px] border-edge-tabs p-5 xl:w-[316px] xl:overflow-y-auto xl:border-t-0 xl:border-l-[0.5px]">
                            {pullRequests.length > 1 ? (
                                <RailSection title={trans('Open pull requests')} first quiet aside={<span className="text-[12px]/4 text-fg-tertiary">{pullRequests.length}</span>}>
                                    <div className="flex flex-col gap-0.5">
                                        {pullRequests.map((pull) => (
                                            <Link
                                                key={pull.number}
                                                href={pullHref(pull.number)}
                                                className={cn('flex h-[34px] items-center gap-2.5 rounded-lg px-2.5 transition-colors duration-150 hover:bg-edge', pull.number === pullRequest.number && 'bg-edge')}
                                            >
                                                <span className="shrink-0 font-ui-mono text-[12px]/4 text-fg-muted">#{pull.number}</span>
                                                <span className="truncate text-[13px]/5 font-medium text-fg-primary">{pull.title}</span>
                                            </Link>
                                        ))}
                                    </div>
                                </RailSection>
                            ) : null}

                            <RailSection
                                title={trans('Checks')}
                                first={pullRequests.length <= 1}
                                quiet
                                aside={
                                    pullRequest.checks && pullRequest.checks.length ? (
                                        <span className={cn('text-[12px]/4 font-medium', passed === pullRequest.checks.length ? 'text-status-live' : 'text-fg-tertiary')}>
                                            {passed === pullRequest.checks.length
                                                ? trans('All :count passed', {
                                                      count: String(passed),
                                                  })
                                                : trans(':passed of :count passed', {
                                                      passed: String(passed),
                                                      count: String(pullRequest.checks.length),
                                                  })}
                                        </span>
                                    ) : undefined
                                }
                            >
                                {pullRequest.checks === null ? (
                                    <p className="text-[12px]/[18px] text-fg-tertiary">
                                        {trans('ServerOS can’t read checks on this repository.') + ' '}
                                        <a href={pullRequest.url + '/checks'} target="_blank" rel="noopener" className="underline decoration-edge-strong underline-offset-2 transition-colors duration-150 hover:text-fg-secondary">
                                            {trans('See them on GitHub')}
                                        </a>
                                        .
                                    </p>
                                ) : !pullRequest.checks.length ? (
                                    <p className="text-[12px]/[18px] text-fg-tertiary">{trans('No checks ran on this commit.')}</p>
                                ) : null}
                                {(pullRequest.checks ?? []).map((check, index) => (
                                    <div key={check.name + index} className="flex items-start gap-2.5">
                                        <CheckMark state={check.state} />
                                        <span className="min-w-0 flex-1 truncate text-[13px]/5 font-medium text-fg-primary">{check.name}</span>
                                    </div>
                                ))}
                            </RailSection>

                            <RailSection title={trans('Reviews')} quiet>
                                {pullRequest.reviews === null ? (
                                    <p className="text-[12px]/[18px] text-fg-tertiary">{trans('ServerOS couldn’t read the reviews.')}</p>
                                ) : !pullRequest.reviews.length ? (
                                    <p className="text-[12px]/[18px] text-fg-tertiary">{trans('No reviews yet.')}</p>
                                ) : null}
                                {(pullRequest.reviews ?? []).map((review) => (
                                    <div key={review.author} className="flex items-start gap-2.5">
                                        <CheckMark state={review.state === 'approved' ? 'success' : review.state === 'changes_requested' ? 'failure' : 'neutral'} />
                                        <div className="flex min-w-0 flex-1 flex-col">
                                            <span className="truncate text-[13px]/5 font-medium text-fg-primary">{reviewLabel(review)}</span>
                                            {review.at ? (
                                                <span className="text-[12px]/4 text-fg-tertiary" suppressHydrationWarning>
                                                    {timeAgo(review.at)}
                                                </span>
                                            ) : null}
                                        </div>
                                    </div>
                                ))}
                            </RailSection>

                            {pullRequest.machines.length ? (
                                <RailSection title={trans('Machines')} quiet>
                                    <div className="flex flex-col gap-0.5">
                                        {pullRequest.machines.map((machine) => (
                                            <Link
                                                key={machine.id}
                                                href={machineHref(machine.id)}
                                                className={cn('flex h-[34px] items-center gap-2.5 rounded-lg px-2.5 transition-colors duration-150 hover:bg-edge', highlighted.has(machine.id) && 'bg-edge')}
                                            >
                                                <BrandLogo name={machine.provider} size={14} />
                                                <span className="truncate text-[13px]/5 font-medium text-fg-primary">{machine.name}</span>
                                                <span className="grow" />
                                                <span className="text-[12px]/4 text-fg-tertiary">
                                                    {machine.changes === 1
                                                        ? trans('1 change')
                                                        : trans(':count changes', {
                                                              count: String(machine.changes),
                                                          })}
                                                </span>
                                                <FilledIcon name="chevron-right" className="text-fg-secondary" />
                                            </Link>
                                        ))}
                                    </div>
                                </RailSection>
                            ) : null}
                        </aside>
                    </div>
                </div>
            )}
        </>
    );
}
