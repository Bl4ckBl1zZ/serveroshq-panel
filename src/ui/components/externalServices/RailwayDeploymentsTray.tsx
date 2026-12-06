/**
 * A service imported from Railway: its newest deployments (`railwayDeployments`), newest first,
 * with the one it runs now marked. People who can change it read their logs, roll back to an
 * earlier one (after asking) and cancel one still on its way.
 */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import DashTray from '@/ui/components/dash/DashTray';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import { railwayStatusWord } from '@/ui/components/externalServices/railway';
import type { RailwayDeploymentRow, RailwayDeployments } from '@/ui/components/externalServices/railway';
import RailwayConfirmDialog from '@/ui/components/externalServices/RailwayConfirmDialog';
import RailwayLogsDialog from '@/ui/components/externalServices/RailwayLogsDialog';
import type { RailwayBusy, RailwayRunOptions } from '@/ui/components/externalServices/useRailwayActions';
import { railwayDeploymentBadge } from '@/ui/components/integrations/railway';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { timeAgo } from '@/ui/lib/timeAgo';

type Props = {
    workspaceSlug: string;
    serviceId: number;
    serviceName: string;
    /** Undefined while it loads. */
    deployments: RailwayDeployments | null | undefined;
    /** Logs, roll back and cancel. */
    canManage: boolean;
    /** False while the account's token is failing: roll back and cancel are off. */
    writable: boolean;
    busy: RailwayBusy;
    onRun: (action: 'rollback' | 'cancel', options: RailwayRunOptions) => void;
};

const tagClass = 'rounded-[5px] border-[0.5px] border-edge-strong bg-surface-badge px-1.5 text-[11px]/4 font-medium text-fg-tertiary';

function Commit({ deployment }: { deployment: RailwayDeploymentRow }) {
    if (deployment.commit === null) return <span className="text-fg-faint">–</span>;

    return (
        <span className="flex min-w-0 items-center gap-2" title={deployment.commit.message ?? deployment.commit.hash}>
            <span className="shrink-0 font-ui-mono text-[12px]/4 text-fg-primary">{deployment.commit.hash.slice(0, 7)}</span>
            {deployment.commit.message ? <span className="max-w-[420px] min-w-0 truncate tracking-[-0.005em]">{deployment.commit.message}</span> : null}
        </span>
    );
}

export default function RailwayDeploymentsTray({ workspaceSlug, serviceId, serviceName, deployments, canManage, writable, busy, onRun }: Props) {
    // Times are in the viewer's time zone, which only the browser knows.
    const mounted = useMounted();
    const [rollingBack, setRollingBack] = useState<RailwayDeploymentRow | null>(null);
    const [rollbackOpen, setRollbackOpen] = useState(false);
    const [rollbackError, setRollbackError] = useState<string | null>(null);
    const [logsOf, setLogsOf] = useState<RailwayDeploymentRow | null>(null);
    const [logsOpen, setLogsOpen] = useState(false);

    const list = deployments?.list ?? [];
    const off = !writable || busy !== null;

    function askRollback(deployment: RailwayDeploymentRow): void {
        setRollingBack(deployment);
        setRollbackError(null);
        setRollbackOpen(true);
    }

    function rollBack(): void {
        if (rollingBack === null) return;
        setRollbackError(null);
        onRun('rollback', { deploymentId: rollingBack.id, onSuccess: () => setRollbackOpen(false), onError: setRollbackError });
    }

    function openLogs(deployment: RailwayDeploymentRow): void {
        setLogsOf(deployment);
        setLogsOpen(true);
    }

    return (
        <DashTray icon="update-fill" title={trans('Deployments')} panelClass="p-0">
            {deployments?.error ? (
                <p className="border-b-[0.5px] border-edge px-5 py-2.5 text-[12.5px]/[18px] text-status-down" role="alert">
                    {deployments.error}
                </p>
            ) : null}
            {deployments === undefined || deployments === null ? (
                <div className="flex flex-col" role="status" aria-label={trans('Loading…')}>
                    {[1, 2, 3].map((n) => (
                        <div key={n} className="flex h-11 items-center gap-4 border-b-[0.5px] border-edge px-5 last:border-b-0">
                            <span className="h-3 w-20 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                            <span className="h-3 w-48 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                        </div>
                    ))}
                </div>
            ) : list.length === 0 ? (
                deployments.error ? null : <p className="px-5 py-3 text-[13px]/5 text-fg-muted">{trans('No deploys yet.')}</p>
            ) : (
                <DashTable
                    head={
                        <>
                            <DashTh first width={190}>
                                {trans('Status')}
                            </DashTh>
                            <DashTh icon="branch" fill>
                                {trans('Commit')}
                            </DashTh>
                            <DashTh width={140}>{trans('Railway status')}</DashTh>
                            <DashTh width={140} className={canManage ? undefined : 'border-r-0!'}>
                                {trans('Created')}
                            </DashTh>
                            {canManage ? (
                                <DashTh width={230} className="border-r-0!">
                                    <span className="sr-only">{trans('Actions')}</span>
                                </DashTh>
                            ) : null}
                        </>
                    }
                >
                    {list.map((deployment) => {
                        const badge = railwayDeploymentBadge(deployment.state);

                        return (
                            <DashTr key={deployment.id}>
                                <DashTd first>
                                    <StatusBadge status={badge.status} label={badge.label} />
                                    {deployment.current && !deployment.stopped ? <span className={tagClass}>{trans('Running')}</span> : null}
                                </DashTd>
                                <DashTd>
                                    <Commit deployment={deployment} />
                                </DashTd>
                                <DashTd>
                                    <span className="truncate text-fg-tertiary">{railwayStatusWord(deployment.status)}</span>
                                </DashTd>
                                <DashTd className={canManage ? undefined : 'border-r-0!'}>
                                    <span className="truncate tabular-nums" title={mounted ? new Date(deployment.createdAt).toLocaleString() : undefined}>
                                        {mounted ? timeAgo(deployment.createdAt) : ''}
                                    </span>
                                </DashTd>
                                {canManage ? (
                                    <DashTd className="border-r-0!">
                                        <span className="ml-auto flex items-center gap-1.5">
                                            {deployment.canCancel ? (
                                                <DashButton
                                                    size="sm"
                                                    label={trans('Cancel deploy')}
                                                    loading={busy === 'cancel'}
                                                    disabled={off}
                                                    onClick={() => onRun('cancel', { deploymentId: deployment.id })}
                                                />
                                            ) : null}
                                            {deployment.canRollback && !deployment.current ? (
                                                <DashButton size="sm" label={trans('Roll back')} disabled={off} onClick={() => askRollback(deployment)} />
                                            ) : null}
                                            <DashButton size="sm" label={trans('Logs')} onClick={() => openLogs(deployment)} />
                                        </span>
                                    </DashTd>
                                ) : null}
                            </DashTr>
                        );
                    })}
                </DashTable>
            )}

            {canManage ? (
                <>
                    <RailwayConfirmDialog
                        open={rollbackOpen}
                        onOpenChange={setRollbackOpen}
                        title={trans('Roll back :name?', { name: serviceName })}
                        description={trans('Railway deploys this earlier version of :name again and switches over to it once it’s up.', { name: serviceName })}
                        confirmLabel={trans('Roll back')}
                        loading={busy === 'rollback'}
                        disabled={!writable || (busy !== null && busy !== 'rollback')}
                        error={rollbackError}
                        onConfirm={rollBack}
                    >
                        {rollingBack ? (
                            <div className="flex min-w-0 items-center gap-3 rounded-[10px] border-[0.5px] border-edge-card bg-surface-card px-3 py-2 text-[13px]/5 text-fg-secondary">
                                <span className="min-w-0 flex-1">
                                    <Commit deployment={rollingBack} />
                                </span>
                                <span className="shrink-0 text-[12px]/4 text-fg-muted">{timeAgo(rollingBack.createdAt)}</span>
                            </div>
                        ) : null}
                    </RailwayConfirmDialog>
                    <RailwayLogsDialog
                        open={logsOpen}
                        onOpenChange={setLogsOpen}
                        workspaceSlug={workspaceSlug}
                        serviceId={serviceId}
                        serviceName={serviceName}
                        deployment={logsOf}
                    />
                </>
            ) : null}
        </DashTray>
    );
}