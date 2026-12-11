/** resources/js/components/machines/MachineUpdatesTab.vue */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { MachineOverviewData } from '@/ui/components/machines/MachineOverview';
import UpdateRestartsNote from '@/ui/components/machines/UpdateRestartsNote';
import { sendJson } from '@/ui/components/updates/updates';
import { errorMessage } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { listUnits, type ScheduledInstall } from '@/ui/lib/updateRestarts';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import updatesRoutes from '@/ui/routes/workspace/machines/updates';
import rolloutRoutes from '@/ui/routes/workspace/updates/rollouts';

export default function MachineUpdatesTab({
    updates,
    canManage,
    connected,
    machineId,
    onReview,
    onScan,
}: {
    updates: MachineOverviewData['updates'];
    canManage: boolean;
    connected: boolean;
    machineId: number;
    onReview?: () => void;
    onScan?: () => void;
}) {
    const page = usePage<{ workspace: { slug: string } }>();
    const [cancelling, setCancelling] = useState<number | null>(null);
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState('');
    const [saving, setSaving] = useState(false);

    const and = trans('and');
    const scheduled = updates.scheduled ?? [];
    const heldBack = updates.heldBack ?? [];
    const protectedUnits = updates.protected ?? [];
    const known = updates.restartsKnown ?? false;
    const mayRestart = updates.mayRestart ?? [];
    const restartsFor = (name: string) => (updates.packages.find((p) => p.name === name)?.services ?? []).map((s) => s.unit);

    async function cancel(install: ScheduledInstall): Promise<void> {
        if (cancelling !== null) return;
        setCancelling(install.id);
        try {
            await sendJson('DELETE', onWorkspace(rolloutRoutes.cancel({ workspace: page.props.workspace.slug, rollout: install.id })).url);
            toast.success(trans('Install cancelled.'));
            router.reload({ only: ['overview'] });
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setCancelling(null);
        }
    }

    function edit(): void {
        setDraft(protectedUnits.join(', '));
        setEditing(true);
    }

    async function saveProtected(): Promise<void> {
        if (saving) return;
        setSaving(true);
        try {
            await sendJson('PUT', onWorkspace(updatesRoutes.protect({ workspace: page.props.workspace.slug, machine: machineId })).url, {
                services: draft
                    .split(/[\s,]+/)
                    .map((u) => u.trim())
                    .filter(Boolean),
            });
            setEditing(false);
            router.reload({ only: ['overview'] });
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setSaving(false);
        }
    }

    return (
        <div className="flex flex-col gap-3 px-6 py-4">
            <section className="dash-card flex flex-col overflow-hidden">
                <div className="flex flex-wrap items-center gap-3 px-[18px] py-3">
                    <div className="flex min-w-0 flex-1 flex-col">
                        <h2 className="text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">
                            {updates.count === 0
                                ? trans('Up to date')
                                : updates.count === 1
                                  ? trans('1 update waiting')
                                  : trans(':count updates waiting', {
                                        count: String(updates.count),
                                    })}
                        </h2>
                        <p className="text-[13px]/5 text-fg-tertiary" suppressHydrationWarning>
                            {updates.security ? (
                                <>
                                    {trans(':count for security', {
                                        count: String(updates.security),
                                    })}{' '}
                                    ·{' '}
                                </>
                            ) : null}
                            {updates.checkedAt
                                ? trans('Checked :ago', {
                                      ago: timeAgo(updates.checkedAt),
                                  })
                                : trans('Not checked yet')}
                        </p>
                    </div>
                    {canManage ? <DashButton icon="lock-fill" label={trans('Security scan')} onClick={() => onScan?.()} /> : null}
                    {canManage ? (
                        <DashButton
                            icon="update-fill"
                            label={updates.count ? trans('Review and install') : trans('Check for updates')}
                            disabled={!connected}
                            onClick={() => onReview?.()}
                        />
                    ) : null}
                </div>
                {updates.count && mayRestart.length ? (
                    <div className="border-t-[0.5px] border-edge-row px-[18px] py-3">
                        <UpdateRestartsNote restarts={mayRestart} />
                    </div>
                ) : null}
                {heldBack.length ? (
                    <div className="flex flex-col gap-1 border-t-[0.5px] border-edge-row px-[18px] py-2.5 text-[13px]/5">
                        {heldBack.map((held) => (
                            <p key={held.name} className="text-status-pending">
                                {trans('Held back: :name, because it may restart :units', {
                                    name: held.name,
                                    units: listUnits(held.units, and),
                                })}
                                {held.security ? <span className="text-fg-muted"> · {trans('security fix, still waiting')}</span> : null}
                            </p>
                        ))}
                        <p className="text-[12px]/4 text-fg-muted">
                            {trans('Scheduled installs and rollouts leave these out. Install them by hand from Review and install.')}
                        </p>
                    </div>
                ) : null}
                {updates.rebootRequired ? (
                    <p className="border-t-[0.5px] border-edge-row px-[18px] py-2.5 text-[13px]/5 text-status-pending">
                        {trans('An installed update waits for a restart. Restart from Review and install when it suits you.')}
                    </p>
                ) : null}
                {updates.packages.length ? (
                    <DashTable
                        className="border-t-[0.5px] border-edge-row"
                        head={
                            <>
                                <DashTh icon="package-fill" width={260} first>
                                    {trans('Package')}
                                </DashTh>
                                <DashTh icon="history" width={220}>
                                    {trans('Installed')}
                                </DashTh>
                                <DashTh icon="update-fill" width={220}>
                                    {trans('New')}
                                </DashTh>
                                <DashTh icon="lock-fill" width={known ? 140 : undefined} fill={!known} className={known ? undefined : 'border-r-0!'}>
                                    {trans('Kind')}
                                </DashTh>
                                {known ? (
                                    <DashTh icon="activity-fill" fill className="border-r-0!">
                                        {trans('May restart')}
                                    </DashTh>
                                ) : null}
                            </>
                        }
                    >
                        {updates.packages.map((update) => (
                            <DashTr key={update.name}>
                                <DashTd first>
                                    <span className="font-medium tracking-[-0.01em] text-fg-primary">{update.name}</span>
                                    {(update.archs?.length ?? 0) > 1 ? (
                                        <span className="ml-2 hidden font-ui-mono text-[11px] text-fg-muted sm:inline">{update.archs!.join(', ')}</span>
                                    ) : null}
                                </DashTd>
                                <DashTd>
                                    <span className="max-w-[200px] truncate font-ui-mono text-[12px] text-fg-muted">{update.from ?? '–'}</span>
                                </DashTd>
                                <DashTd>
                                    <span className="max-w-[200px] truncate font-ui-mono text-[12px] text-fg-secondary">{update.to ?? '–'}</span>
                                </DashTd>
                                <DashTd className={known ? undefined : 'border-r-0!'}>
                                    {update.security ? (
                                        <StatusBadge status="pending" label={trans('Security')} />
                                    ) : (
                                        <span className="text-fg-muted">{trans('Regular')}</span>
                                    )}
                                </DashTd>
                                {known ? (
                                    <DashTd className="border-r-0!">
                                        <span className={`truncate font-ui-mono text-[12px] ${restartsFor(update.name).length ? 'text-fg-secondary' : 'text-fg-muted'}`}>
                                            {restartsFor(update.name).join(', ') || '–'}
                                        </span>
                                    </DashTd>
                                ) : null}
                            </DashTr>
                        ))}
                    </DashTable>
                ) : null}
                {updates.packages.length < updates.count ? (
                    <p className="border-t-[0.5px] border-edge-row px-[18px] py-2.5 text-[12px]/4 text-fg-muted">
                        {trans('Showing :shown of :count. Review and install lists them all.', {
                            shown: String(updates.packages.length),
                            count: String(updates.count),
                        })}
                    </p>
                ) : null}
            </section>

            {scheduled.length ? (
                <section className="dash-card flex flex-col overflow-hidden">
                    <h2 className="px-[18px] py-3 text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Planned installs')}</h2>
                    <DashTable
                        className="border-t-[0.5px] border-edge-row"
                        head={
                            <>
                                <DashTh icon="history" width={220} first>
                                    {trans('When')}
                                </DashTh>
                                <DashTh icon="package-fill" fill>
                                    {trans('What')}
                                </DashTh>
                                {canManage ? <DashTh width={120} className="border-r-0!" /> : null}
                            </>
                        }
                    >
                        {scheduled.map((install) => (
                            <DashTr key={install.id}>
                                <DashTd first>
                                    <span className="text-fg-primary tabular-nums" suppressHydrationWarning>
                                        {install.scheduledFor ? new Date(install.scheduledFor).toLocaleString() : '–'}
                                    </span>
                                </DashTd>
                                <DashTd>
                                    <span className="truncate text-fg-secondary">
                                        {install.everything
                                            ? trans('Every waiting update')
                                            : install.packages === 1
                                              ? trans('1 update')
                                              : trans(':count updates', { count: String(install.packages) })}
                                    </span>
                                    {install.machines > 1 ? (
                                        <span className="ml-2 text-fg-muted">
                                            {trans('part of a rollout on :count machines', { count: String(install.machines) })}
                                        </span>
                                    ) : null}
                                </DashTd>
                                {canManage ? (
                                    <DashTd className="border-r-0!">
                                        {install.machines === 1 ? (
                                            <DashButton size="sm" label={trans('Cancel')} loading={cancelling === install.id} onClick={() => void cancel(install)} />
                                        ) : null}
                                    </DashTd>
                                ) : null}
                            </DashTr>
                        ))}
                    </DashTable>
                </section>
            ) : null}

            <section className="dash-card flex flex-wrap items-center gap-3 px-[18px] py-3">
                <div className="flex min-w-0 flex-1 flex-col">
                    <h2 className="text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Protected services')}</h2>
                    {!editing ? (
                        <p className="text-[13px]/5 text-fg-tertiary">
                            {protectedUnits.length
                                ? protectedUnits.join(', ')
                                : trans('None. Name services that scheduled installs and rollouts mustn’t restart, like postgresql.service.')}
                        </p>
                    ) : (
                        <form
                            className="mt-2 flex flex-wrap items-center gap-2"
                            onSubmit={(event) => {
                                event.preventDefault();
                                void saveProtected();
                            }}
                        >
                            <input
                                value={draft}
                                onChange={(event) => setDraft(event.target.value)}
                                type="text"
                                aria-label={trans('Protected services')}
                                placeholder="postgresql.service, docker.service"
                                className="h-8 min-w-0 flex-1 rounded-[8px] border border-(--ds-border) bg-(--ds-field) px-2 font-ui-mono text-[12px] outline-none focus-visible:border-(--ds-border-hover)"
                            />
                            <DashButton size="sm" variant="primary" type="submit" label={trans('Save')} loading={saving} />
                            <DashButton size="sm" label={trans('Cancel')} onClick={() => setEditing(false)} />
                        </form>
                    )}
                    {!editing && protectedUnits.length && !known && updates.count ? (
                        <p className="text-[12px]/4 text-fg-muted">
                            {trans('This machine’s daemon doesn’t say what updates restart, so nothing is held back. Update it with “sudo serverosd update”.')}
                        </p>
                    ) : null}
                </div>
                {canManage && !editing ? <DashButton size="sm" label={trans('Edit')} onClick={edit} /> : null}
            </section>
        </div>
    );
}
