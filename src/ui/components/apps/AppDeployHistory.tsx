/** resources/js/components/apps/AppDeployHistory.vue */
import { useRef, useState } from 'react';
import type { DeployRow } from '@/ui/components/apps/appTypes';
import { messageFor, rowStatus, seconds, sendJson, shortSha, triggerLabel } from '@/ui/components/apps/appTypes';
import DashButton from '@/ui/components/dash/DashButton';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import FilterPills from '@/ui/components/dash/FilterPills';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import { describe, errorMessage } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { jobStatus } from '@/ui/lib/jobStatus';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import appsRoutes from '@/ui/routes/workspace/apps';

type Props = {
    /** Undefined while the page is still loading it. */
    rows: DeployRow[] | undefined;
    messages?: Record<string, string>;
    workspaceSlug: string;
    machineId: number;
    service: string;
    liveCommit: string | null;
    source: 'git' | 'upload' | 'image';
    onLog?: (jobId: string) => void;
};

const PAGE = 20;

const failed = (row: DeployRow): boolean => ['failed', 'timed_out', 'refused', 'stale'].includes(row.state);

export default function AppDeployHistory({ rows, messages, workspaceSlug, machineId, service, liveCommit, source, onLog }: Props) {
    const [older, setOlder] = useState<DeployRow[]>([]);
    const [more, setMore] = useState(() => (rows ? rows.length >= PAGE : false));
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [filter, setFilter] = useState<'all' | 'failed'>('all');

    // The rows as they are now, for a load that finishes after they changed.
    const rowsNow = useRef(rows);

    useWatch(rows, (fresh) => {
        rowsNow.current = fresh;
        if (!fresh) return;
        const kept = older.filter((row) => !fresh.some((r) => r.id === row.id));
        setOlder(kept);
        if (kept.length === 0) setMore(fresh.length >= PAGE);
    });

    const all = [...(rows ?? []), ...older];
    const shown = filter === 'failed' ? all.filter(failed) : all;
    const pills = [
        { value: 'all' as const, label: trans('All'), count: all.length },
        {
            value: 'failed' as const,
            label: trans('Failed'),
            count: all.filter(failed).length,
        },
    ];

    // The newest deploy that put the live commit in place.
    const liveRow = (() => {
        const live = liveCommit;
        if (!live) return null;

        return all.find((row) => row.state === 'succeeded' && !!row.commit && row.commit.startsWith(live))?.id ?? null;
    })();

    async function loadMore(): Promise<void> {
        const last = all.at(-1);
        if (!last?.createdAt || loading) return;
        setLoading(true);
        setError(null);
        try {
            const answer = await sendJson(
                onWorkspace(
                    appsRoutes.deploys(
                        {
                            workspace: workspaceSlug,
                            machine: machineId,
                            service,
                        },
                        { query: { before: last.createdAt, limit: 30 } },
                    ),
                ).url,
                'GET',
            );
            if (!answer.ok) {
                setError(describe(answer.status, answer.body));

                return;
            }
            const fetched = (answer.body.deploys ?? []) as DeployRow[];
            setOlder((current) => {
                const seen = new Set([...(rowsNow.current ?? []), ...current].map((row) => row.id));

                return [...current, ...fetched.filter((row) => !seen.has(row.id))];
            });
            setMore(answer.body.more === true);
        } catch (cause) {
            setError(errorMessage(cause));
        } finally {
            setLoading(false);
        }
    }

    function badge(row: DeployRow): {
        status: ReturnType<typeof rowStatus>['status'];
        label: string;
    } {
        if (row.state === 'running' || row.state === 'queued') {
            return {
                status: 'deploying',
                label: jobStatus(row.state, row.phase, row.progress).label,
            };
        }

        return rowStatus(row);
    }

    function version(row: DeployRow): { sha: string | null; text: string } {
        if (row.image && !row.commit) return { sha: null, text: row.image };
        const sha = shortSha(row.commit);
        const message = messageFor(messages, row.commit);
        if (message) return { sha, text: message };
        if (source === 'upload' && row.kind === 'deploy') {
            return { sha, text: trans('Uploaded code') };
        }

        return { sha, text: sha ? '' : '–' };
    }

    function duration(row: DeployRow): string {
        if (row.durationSecs !== null) return seconds(row.durationSecs);
        if (row.state === 'running' || row.state === 'queued') {
            return trans('Going');
        }

        return '–';
    }

    return (
        <section className="dash-card flex flex-col overflow-hidden">
            <div className="flex flex-wrap items-center gap-3 px-[18px] py-3">
                <div className="flex min-w-0 flex-1 flex-col">
                    <h2 className="text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Deploys')}</h2>
                    <p className="text-[13px]/5 text-fg-tertiary">{trans('Every deploy and rollback of :app. Open one to read its log.', { app: service })}</p>
                </div>
                {rows ? <FilterPills value={filter} onValueChange={setFilter} options={pills} label={trans('Show')} /> : null}
            </div>

            <DashTable
                className="border-t-[0.5px] border-edge-row"
                head={
                    <>
                        <DashTh icon="history" width={150} first>
                            {trans('When')}
                        </DashTh>
                        <DashTh icon="code-fill" fill>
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
                {shown.map((row) => {
                    const v = version(row);
                    const b = badge(row);

                    return (
                        <DashTr
                            key={row.id}
                            clickable
                            tabIndex={0}
                            aria-label={trans('Open the log')}
                            onClick={() => onLog?.(row.id)}
                            onKeyDown={(event) => {
                                if (event.key === 'Enter') onLog?.(row.id);
                            }}
                        >
                            <DashTd first>
                                <span className="text-fg-primary" title={row.createdAt ? new Date(row.createdAt).toLocaleString() : undefined} suppressHydrationWarning>
                                    {timeAgo(row.createdAt)}
                                </span>
                            </DashTd>
                            <DashTd>
                                {v.sha ? <span className="shrink-0 font-ui-mono text-[12px] text-fg-muted">{v.sha}</span> : null}
                                <span className={cn('max-w-[420px] min-w-0 truncate text-fg-primary', !v.sha && row.image && 'font-ui-mono text-[12px]')} title={v.text}>
                                    {row.kind === 'rollback' ? trans('Rolled back to this') : v.text}
                                </span>
                                {row.id === liveRow ? (
                                    <span className="flex h-[20px] shrink-0 items-center gap-[5px] rounded-[10px] bg-status-live/14 pr-2 pl-[7px] text-[11.5px]/4 font-medium text-status-live">
                                        <span className="size-1.5 rounded-full bg-status-live" aria-hidden="true" />
                                        {trans('Live')}
                                    </span>
                                ) : null}
                            </DashTd>
                            <DashTd>
                                {triggerLabel(row.trigger, row.kind)}
                                {row.noCache ? <span className="text-fg-muted">{trans('· no cache')}</span> : null}
                            </DashTd>
                            <DashTd>{row.by ?? '–'}</DashTd>
                            <DashTd>
                                <StatusBadge status={b.status} label={b.label} />
                            </DashTd>
                            <DashTd className="border-r-0!">
                                <span className="font-ui-mono text-[12px] text-fg-tertiary">{duration(row)}</span>
                            </DashTd>
                        </DashTr>
                    );
                })}
                {!rows ? (
                    <tr>
                        <td colSpan={6} className="px-5 py-4 text-[13px]/5 text-fg-muted">
                            {trans('Loading deploys…')}
                        </td>
                    </tr>
                ) : shown.length === 0 ? (
                    <tr>
                        <td colSpan={6} className="px-5 py-4 text-[13px]/5 text-fg-muted">
                            {filter === 'failed' ? trans('None of these failed.') : trans('No deploys yet.')}
                        </td>
                    </tr>
                ) : null}
            </DashTable>

            {rows && (more || error) ? (
                <div className="flex items-center gap-3 border-t-[0.5px] border-edge-row px-[18px] py-2.5">
                    {error ? <p className="grow text-[12px]/4 text-status-down">{error}</p> : <span className="grow" />}
                    {more ? <DashButton size="sm" label={trans('Show older')} loading={loading} onClick={() => void loadMore()} /> : null}
                </div>
            ) : null}
        </section>
    );
}
