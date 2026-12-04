/** resources/js/components/backups/HistoryTable.vue */
import { CircleCheck, CircleMinus, CircleX, Ellipsis, LoaderCircle, RotateCcw } from 'lucide-react';
import type { ComponentProps } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import TintBadge from '@/ui/components/summary/TintBadge';
import type { TintTone } from '@/ui/components/summary/TintBadge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';
import { size, when } from './backups';
import type { BackupRow, BackupState } from './backups';

type Icon = ComponentProps<typeof TintBadge>['icon'];

function badges(): Record<BackupState, { tone: TintTone; icon: Icon; label: string; spin?: boolean }> {
    return {
        succeeded: { tone: 'green', icon: CircleCheck, label: trans('Done') },
        failed: { tone: 'red', icon: CircleX, label: trans('Failed') },
        running: { tone: 'blue', icon: LoaderCircle, label: trans('Running'), spin: true },
        queued: { tone: 'blue', icon: LoaderCircle, label: trans('Queued'), spin: true },
        skipped: { tone: 'grey', icon: CircleMinus, label: trans('Nothing to keep') },
    };
}

function triggers(): Record<BackupRow['trigger'], string> {
    return {
        manual: trans('By hand'),
        scheduled: trans('Scheduled'),
        workflow: trans('By a workflow'),
        'pre-restore': trans('Taken before a restore'),
        'pre-deploy': trans('Taken before a deploy'),
    };
}

const serviceHref = (backup: BackupRow) => workspacePath(`/machines/${backup.machine.id}/services/${backup.service}`);

export default function HistoryTable({ history, canManage, onRestore }: { history: BackupRow[]; canManage: boolean; onRestore?: (backup: BackupRow) => void }) {
    // Dates are in the viewer's time zone, which only the browser knows.
    const mounted = useMounted();
    const badgeOf = badges();
    const triggerOf = triggers();

    function restoreNote(backup: BackupRow): string | null {
        const restore = backup.restore;
        if (!restore) return null;
        if (restore.state === 'failed') return trans('Restore failed');
        if (restore.state === 'succeeded') return trans('Restored :when', { when: mounted ? when(restore.at, true) : '' });

        return trans('Restoring…');
    }

    return (
        <DashTable
            head={
                <>
                    <DashTh icon="layers-fill" width={250} first>
                        {trans('Service')}
                    </DashTh>
                    <DashTh icon="machines-fill" width={140}>
                        {trans('Machine')}
                    </DashTh>
                    <DashTh icon="setup-fill" width={150}>
                        {trans('Status')}
                    </DashTh>
                    <DashTh icon="zip-fill" width={96}>
                        {trans('Size')}
                    </DashTh>
                    <DashTh icon="database-fill" width={270}>
                        {trans('Where')}
                    </DashTh>
                    <DashTh icon="activity-fill" width={150}>
                        {trans('When')}
                    </DashTh>
                    <DashTh fill className="border-r-0!" />
                </>
            }
        >
            {history.map((backup) => {
                const note = restoreNote(backup);
                const badge = badgeOf[backup.state];

                return (
                    <DashTr key={backup.id}>
                        <DashTd first>
                            <BrandLogo name={backup.serviceLabel} />
                            <span className="flex min-w-0 flex-col">
                                <Link
                                    href={serviceHref(backup)}
                                    className="max-w-[180px] truncate text-[13px]/[18px] font-medium tracking-[-0.01em] text-fg-primary hover:underline hover:underline-offset-2"
                                    title={backup.serviceName}
                                >
                                    {backup.serviceLabel}
                                </Link>
                                <span className="truncate text-[11.5px]/4 text-fg-tertiary">
                                    {triggerOf[backup.trigger] ?? trans('By hand')}
                                    {note ? (
                                        <>
                                            {' · '}
                                            <span
                                                className={cn(
                                                    backup.restore?.state === 'failed' && 'text-status-down',
                                                    ['queued', 'running'].includes(backup.restore?.state ?? '') && 'text-status-deploying',
                                                )}
                                                title={backup.restore?.error ?? undefined}
                                            >
                                                {note}
                                            </span>
                                        </>
                                    ) : null}
                                </span>
                            </span>
                        </DashTd>
                        <DashTd>
                            <span className="truncate">{backup.machine.name}</span>
                        </DashTd>
                        <DashTd>
                            <TintBadge tone={badge.tone} icon={badge.icon} spin={badge.spin} label={badge.label} />
                        </DashTd>
                        <DashTd>
                            {backup.bytes !== null ? (
                                <span className="font-ui-mono text-[12px]/4 text-fg-secondary">{size(backup.bytes)}</span>
                            ) : (
                                <span className="font-medium text-fg-faint">–</span>
                            )}
                        </DashTd>
                        <DashTd>
                            {backup.error ? (
                                <span className="max-w-[250px] truncate text-[12px]/4 text-status-down" title={backup.error}>
                                    {backup.error}
                                </span>
                            ) : backup.location ? (
                                <span className="max-w-[250px] truncate font-ui-mono text-[11.5px]/4 text-fg-tertiary" title={backup.location}>
                                    {backup.location}
                                </span>
                            ) : backup.trigger === 'pre-restore' ? (
                                <span className="truncate text-[12px]/4 text-fg-tertiary">{trans('Kept on :name', { name: backup.machine.name })}</span>
                            ) : backup.destination ? (
                                <span className="truncate text-[12px]/4 text-fg-tertiary">{backup.destination}</span>
                            ) : (
                                <span className="font-medium text-fg-faint">–</span>
                            )}
                        </DashTd>
                        <DashTd>
                            <span className="text-[12px]/4 text-fg-tertiary" title={mounted ? new Date(backup.createdAt).toLocaleString() : undefined}>
                                {mounted ? when(backup.createdAt) : ''}
                            </span>
                        </DashTd>
                        <DashTd className="border-r-0! [&>div]:justify-end">
                            {canManage && backup.state === 'succeeded' ? (
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <button
                                            type="button"
                                            className="flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-fg-muted hover:bg-surface-raised hover:text-fg-secondary focus-visible:outline-2 focus-visible:outline-(--ds-ring) data-[state=open]:bg-surface-raised"
                                            aria-label={trans('Actions for the :serviceName backup', { serviceName: backup.serviceLabel })}
                                        >
                                            <Ellipsis className="size-4" strokeWidth={2} />
                                        </button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="max-w-72 min-w-44 font-ui">
                                        <DropdownMenuItem disabled={backup.cannotRestore !== null} onSelect={() => onRestore?.(backup)}>
                                            <RotateCcw className="size-4" strokeWidth={1.75} />
                                            {backup.trigger === 'pre-restore' ? trans('Undo the restore…') : trans('Restore…')}
                                        </DropdownMenuItem>
                                        {backup.cannotRestore ? <p className="px-2 pt-1 pb-1.5 text-[12px]/4 text-fg-muted">{backup.cannotRestore}</p> : null}
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            ) : null}
                        </DashTd>
                    </DashTr>
                );
            })}
        </DashTable>
    );
}
