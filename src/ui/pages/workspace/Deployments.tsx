/** resources/js/pages/workspace/Deployments.vue */
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import type { DeployRow } from '@/ui/components/apps/appTypes';
import { deployBadge, seconds, shortSha, triggerLabel } from '@/ui/components/apps/appTypes';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import EmptyArt from '@/ui/components/dash/EmptyArt';
import FilterPills from '@/ui/components/dash/FilterPills';
import SearchWell from '@/ui/components/dash/SearchWell';
import type { SearchWellHandle } from '@/ui/components/dash/SearchWell';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import TablePagination from '@/ui/components/dash/TablePagination';
import { usePagination } from '@/ui/composables/usePagination';
import { useWhenVisible } from '@/ui/composables/useWhenVisible';
import { useEventListener } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, router } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import servicesRoutes from '@/ui/routes/workspace/machines/services';
import type { Workspace } from '@/ui/types';

type Deployment = DeployRow & {
    machine: { id: number; name: string };
    /** The app's key, as its page's address has it. */
    service: string;
    /** The app's name in the panel: its label, or its key. */
    name: string;
};

type Filter = 'all' | 'going' | 'failed';

const GOING = ['queued', 'running'];
const FAILED = ['failed', 'timed_out', 'refused', 'stale'];

const going = (row: Deployment): boolean => GOING.includes(row.state);
const failed = (row: Deployment): boolean => FAILED.includes(row.state);

function version(row: Deployment): { text: string; mono: boolean } {
    const sha = shortSha(row.commit);
    if (sha) return { text: sha, mono: true };
    if (row.image) return { text: row.image, mono: true };

    return { text: '–', mono: false };
}

function duration(row: Deployment): string {
    if (row.durationSecs !== null) return seconds(row.durationSecs);

    return going(row) ? trans('Going') : '–';
}

export default function Deployments({ workspace, deploys, limit }: { workspace: Workspace; deploys: Deployment[]; limit: number }) {
    const [filter, setFilter] = useState<Filter>('all');
    const [search, setSearch] = useState('');
    const searchWell = useRef<SearchWellHandle>(null);

    const pills = [
        { value: 'all' as const, label: trans('All'), count: deploys.length },
        { value: 'going' as const, label: trans('Going'), count: deploys.filter(going).length },
        { value: 'failed' as const, label: trans('Failed'), count: deploys.filter(failed).length },
    ];

    const needle = search.trim().toLowerCase();
    const shown = deploys
        .filter((row) => (filter === 'going' ? going(row) : filter === 'failed' ? failed(row) : true))
        .filter((row) => !needle || `${row.name} ${row.service} ${row.machine.name}`.toLowerCase().includes(needle));

    const { page: tablePage, setPage, pageSize, setPageSize, pages, paged, total } = usePagination(shown, 'deployments', [search, filter]);

    /** The app's page, on its Deploys tab. */
    function appUrl(row: Deployment): string {
        const url = onWorkspace(servicesRoutes.show({ workspace: workspace.slug, machine: row.machine.id, service: `app:${row.service}` })).url;

        return `${url}/deploys`;
    }

    function open(row: Deployment, event: MouseEvent | KeyboardEvent): void {
        if (event.metaKey || event.ctrlKey) {
            window.open(appUrl(row), '_blank');

            return;
        }
        router.visit(appUrl(row));
    }

    useEventListener(undefined, 'keydown', (event) => {
        const target = event.target as HTMLElement | null;
        const typing = target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '');

        if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey) {
            event.preventDefault();
            searchWell.current?.focus();
        }
    });

    // While a deploy is going, check back often so its state moves on here.
    const anyGoing = deploys.some(going);
    const whenVisible = useWhenVisible();
    useEffect(() => {
        if (!anyGoing) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let stopped = false;
        const poll = () => {
            if (stopped) return;
            clearTimeout(timer);
            timer = setTimeout(() => whenVisible(() => router.reload({ only: ['deploys'], onFinish: poll })), 5000);
        };
        poll();

        return () => {
            stopped = true;
            clearTimeout(timer);
        };
    }, [anyGoing, whenVisible]);

    return (
        <>
            <Head title={trans('Deployments')} />

            <DashHeader crumbs={[{ label: trans('Deployments') }]} />

            {deploys.length === 0 ? (
                <div className="flex min-h-full flex-col items-center justify-center px-6 py-16 text-center">
                    <EmptyArt kind="drop" />
                    <h2 className="mt-6 text-[15px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('No deploys yet')}</h2>
                    <p className="mt-1 max-w-sm text-[13px]/5 text-pretty text-fg-tertiary">{trans('Deploys and rollbacks of every app show up here.')}</p>
                </div>
            ) : (
                <>
                    <div className="flex min-h-14 flex-wrap items-center gap-2 px-5 py-3">
                        <SearchWell ref={searchWell} value={search} onValueChange={setSearch} placeholder={trans('Search apps or machines')} width={260} shortcut="/" className="max-sm:w-full!" />
                        <FilterPills value={filter} onValueChange={setFilter} options={pills} label={trans('Show')} />
                    </div>

                    <DashTable
                        className="border-t-[0.5px] border-edge-tabs"
                        head={
                            <>
                                <DashTh icon="history" width={150} first>
                                    {trans('When')}
                                </DashTh>
                                <DashTh icon="layers-fill" fill>
                                    {trans('App')}
                                </DashTh>
                                <DashTh icon="code-fill" width={200}>
                                    {trans('Version')}
                                </DashTh>
                                <DashTh icon="branch-fill" width={140}>
                                    {trans('Trigger')}
                                </DashTh>
                                <DashTh icon="user-fill" width={150}>
                                    {trans('By')}
                                </DashTh>
                                <DashTh icon="activity-fill" width={160}>
                                    {trans('State')}
                                </DashTh>
                                <DashTh icon="update-fill" width={110} className="border-r-0!">
                                    {trans('Took')}
                                </DashTh>
                            </>
                        }
                    >
                        {paged.map((row) => {
                            const shownVersion = version(row);

                            return (
                                <DashTr
                                    key={row.id}
                                    clickable
                                    tabIndex={0}
                                    aria-label={trans('Open :name', { name: row.name })}
                                    onClick={(event) => open(row, event)}
                                    onKeyDown={(event) => event.key === 'Enter' && open(row, event)}
                                >
                                    <DashTd first>
                                        <span className="text-fg-primary" title={row.createdAt ? new Date(row.createdAt).toLocaleString() : undefined} suppressHydrationWarning>
                                            {timeAgo(row.createdAt)}
                                        </span>
                                    </DashTd>
                                    <DashTd>
                                        <span className="max-w-[320px] min-w-0 truncate text-fg-primary" title={row.name}>
                                            {row.name}
                                        </span>
                                        <span className="max-w-[200px] min-w-0 truncate text-fg-muted" title={row.machine.name}>
                                            {row.machine.name}
                                        </span>
                                    </DashTd>
                                    <DashTd>
                                        <span
                                            className={cn('max-w-[180px] min-w-0 truncate', shownVersion.mono ? 'font-ui-mono text-[12px] text-fg-muted' : 'text-fg-muted')}
                                            title={row.commit ?? row.image ?? undefined}
                                        >
                                            {shownVersion.text}
                                        </span>
                                    </DashTd>
                                    <DashTd>
                                        {triggerLabel(row.trigger, row.kind)}
                                        {row.noCache ? <span className="text-fg-muted">{trans('· no cache')}</span> : null}
                                    </DashTd>
                                    <DashTd>{row.by ?? '–'}</DashTd>
                                    <DashTd>
                                        <StatusBadge {...deployBadge(row)} />
                                    </DashTd>
                                    <DashTd className="border-r-0!">
                                        <span className="font-ui-mono text-[12px] text-fg-tertiary">{duration(row)}</span>
                                    </DashTd>
                                </DashTr>
                            );
                        })}
                    </DashTable>
                    <TablePagination page={tablePage} onPageChange={setPage} pageSize={pageSize} onPageSizeChange={setPageSize} total={total} pages={pages} />

                    {shown.length === 0 ? (
                        <p className="px-5 py-10 text-center text-[13px]/5 text-fg-muted">{trans('No deploys match these filters.')}</p>
                    ) : deploys.length >= limit ? (
                        <p className="px-5 py-4 text-center text-[12px]/4 text-fg-muted">
                            {trans('Showing the latest :count deploys. Each app’s page has its full history.', { count: String(limit) })}
                        </p>
                    ) : null}
                </>
            )}
        </>
    );
}
