/** resources/js/components/machines/MachineBackupsTab.vue */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import type { MachineOverviewData } from '@/ui/components/machines/MachineOverview';
import { bytesLabel } from '@/ui/components/machines/machineFormat';
import { errorMessage, failIfBad } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import backupsRoutes from '@/ui/routes/workspace/backups';
import machineBackups from '@/ui/routes/workspace/machines/backups';

function status(state: string): { status: DashStatus; label: string } {
    if (state === 'succeeded') return { status: 'live', label: trans('Done') };
    if (['failed', 'timed_out', 'refused'].includes(state)) return { status: 'down', label: trans('Failed') };
    if (state === 'cancelled') return { status: 'stopped', label: trans('Cancelled') };

    return { status: 'deploying', label: trans('Running') };
}

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

export default function MachineBackupsTab({
    machineId,
    workspaceSlug,
    backup,
    backups,
    canManage,
    onChanged,
}: {
    machineId: number;
    workspaceSlug: string;
    backup: MachineOverviewData['backup'];
    backups: MachineOverviewData['backups'];
    canManage: boolean;
    onChanged?: () => void;
}) {
    const [running, setRunning] = useState(false);

    const schedule = backup.schedule === 'daily' ? trans('Every day') : backup.schedule === 'weekly' ? trans('Every week') : trans('Off');
    const scheduleLabel =
        backup.destination && backup.schedule !== 'off'
            ? trans(':schedule, to :destination', {
                  schedule,
                  destination: backup.destination,
              })
            : schedule;

    const backupsUrl = onWorkspace(backupsRoutes.index(workspaceSlug)).url;

    async function runNow(): Promise<void> {
        if (running) return;
        setRunning(true);
        try {
            await failIfBad(
                await fetch(
                    onWorkspace(
                        machineBackups.run({
                            workspace: workspaceSlug,
                            machine: machineId,
                        }),
                    ).url,
                    {
                        method: 'POST',
                        credentials: 'same-origin',
                        headers: {
                            Accept: 'application/json',
                            'X-CSRF-TOKEN': csrf(),
                        },
                    },
                ),
            );
            toast.success(trans('Backup started'));
            onChanged?.();
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setRunning(false);
        }
    }

    return (
        <div className="flex flex-col gap-3 px-6 py-4">
            <section className="dash-card flex flex-col overflow-hidden">
                <div className="flex flex-wrap items-center gap-3 px-[18px] py-3">
                    <div className="flex min-w-0 flex-1 flex-col">
                        <h2 className="text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Backups')}</h2>
                        <p className="text-[13px]/5 text-fg-tertiary">{scheduleLabel}</p>
                    </div>
                    <DashButton icon="settings-fill" label={trans('Schedule and destination')} href={backupsUrl} />
                    {canManage ? <DashButton icon="upload-fill" label={trans('Back up now')} loading={running} onClick={() => void runNow()} /> : null}
                </div>
                {backups.length ? (
                    <DashTable
                        className="border-t-[0.5px] border-edge-row"
                        head={
                            <>
                                <DashTh icon="layers-fill" width={260} first>
                                    {trans('Service')}
                                </DashTh>
                                <DashTh icon="activity-fill" width={160}>
                                    {trans('When')}
                                </DashTh>
                                <DashTh icon="database-fill" width={120}>
                                    {trans('Size')}
                                </DashTh>
                                <DashTh icon="upload-fill" width={180}>
                                    {trans('Destination')}
                                </DashTh>
                                <DashTh icon="check" fill className="border-r-0!">
                                    {trans('Status')}
                                </DashTh>
                            </>
                        }
                    >
                        {backups.map((run) => (
                            <DashTr key={run.id}>
                                <DashTd first>
                                    <span className="max-w-[240px] truncate font-medium tracking-[-0.01em] text-fg-primary" title={run.serviceName}>
                                        {run.serviceName}
                                    </span>
                                </DashTd>
                                <DashTd>
                                    <span title={run.createdAt ? new Date(run.createdAt).toLocaleString() : undefined} suppressHydrationWarning>
                                        {timeAgo(run.createdAt)}
                                    </span>
                                </DashTd>
                                <DashTd>
                                    <span className="font-ui-mono text-[12px] text-fg-tertiary">{run.bytes ? bytesLabel(run.bytes) : '–'}</span>
                                </DashTd>
                                <DashTd>{run.destination ?? '–'}</DashTd>
                                <DashTd className="border-r-0!">
                                    <StatusBadge status={status(run.state).status} label={status(run.state).label} />
                                    {run.error ? (
                                        <span className="max-w-[320px] truncate text-[12px] text-fg-muted" title={run.error}>
                                            {run.error}
                                        </span>
                                    ) : null}
                                </DashTd>
                            </DashTr>
                        ))}
                    </DashTable>
                ) : (
                    <p className="border-t-[0.5px] border-edge-row px-[18px] py-3 text-[13px]/5 text-fg-muted">
                        {backup.schedule === 'off'
                            ? trans('No backups yet. Pick a schedule and a destination in Backups.')
                            : trans('No backups yet. The first runs on schedule.')}
                    </p>
                )}
            </section>
        </div>
    );
}
