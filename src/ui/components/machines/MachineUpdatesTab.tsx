/** resources/js/components/machines/MachineUpdatesTab.vue */
import DashButton from '@/ui/components/dash/DashButton';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { MachineOverviewData } from '@/ui/components/machines/MachineOverview';
import { trans } from '@/ui/lib/i18n';
import { timeAgo } from '@/ui/lib/timeAgo';

export default function MachineUpdatesTab({
    updates,
    canManage,
    connected,
    onReview,
    onScan,
}: {
    updates: MachineOverviewData['updates'];
    canManage: boolean;
    connected: boolean;
    onReview?: () => void;
    onScan?: () => void;
}) {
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
                                <DashTh icon="lock-fill" fill className="border-r-0!">
                                    {trans('Kind')}
                                </DashTh>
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
                                <DashTd className="border-r-0!">
                                    {update.security ? (
                                        <StatusBadge status="pending" label={trans('Security')} />
                                    ) : (
                                        <span className="text-fg-muted">{trans('Regular')}</span>
                                    )}
                                </DashTd>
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
        </div>
    );
}
