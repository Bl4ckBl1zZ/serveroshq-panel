/** resources/js/components/updates/MachinesTable.vue */
import { Lock, RotateCw } from 'lucide-react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import SpinnerArc from '@/ui/components/summary/SpinnerArc';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';
import { machineOnline, shortAgo } from './updates';
import type { UpdatesMachine } from './updates';

export default function MachinesTable({
    machines,
    checking,
    onOpen,
    className,
}: {
    machines: UpdatesMachine[];
    checking: number[];
    onOpen?: (machine: UpdatesMachine) => void;
    className?: string;
}) {
    // "checked 5 min ago" reads the clock and the time zone: only in the browser.
    const mounted = useMounted();

    return (
        <DashTable
            className={className}
            head={
                <>
                    <DashTh icon="machines-fill" width={250} first>
                        {trans('Machine')}
                    </DashTh>
                    <DashTh icon="layers-fill" width={200}>
                        {trans('System')}
                    </DashTh>
                    <DashTh icon="update-fill" width={160}>
                        {trans('Updates')}
                    </DashTh>
                    <DashTh icon="monitors-fill" width={140}>
                        {trans('Security')}
                    </DashTh>
                    <DashTh icon="lock-fill" width={120}>
                        {trans('Held')}
                    </DashTh>
                    <DashTh icon="activity-fill" fill className="border-r-0!">
                        {trans('Status')}
                    </DashTh>
                </>
            }
        >
            {machines.map((machine) => (
                <DashTr key={machine.id} clickable onClick={() => onOpen?.(machine)}>
                    <DashTd first>
                        <BrandLogo name={machine.provider} />
                        <span className="truncate font-medium tracking-[-0.01em] text-fg-primary">{machine.name}</span>
                        {machine.ip ? <span className="truncate font-ui-mono text-[11.5px]/4 text-fg-faint">{machine.ip}</span> : null}
                    </DashTd>
                    <DashTd>
                        <span className="truncate">{machine.os ?? '–'}</span>
                    </DashTd>
                    <DashTd>
                        {!machine.checkedAt ? (
                            <span className="text-fg-faint">{trans('Not checked yet')}</span>
                        ) : machine.updates === 0 ? (
                            <span className="text-fg-muted">{trans('Up to date')}</span>
                        ) : (
                            <span className="font-medium tracking-[-0.01em] tabular-nums">
                                {machine.updates === 1 ? trans('1 update') : trans(':count updates', { count: String(machine.updates) })}
                            </span>
                        )}
                    </DashTd>
                    <DashTd>
                        {machine.security ? (
                            <span className="flex items-center gap-2 font-medium text-fg-primary tabular-nums">
                                <span className="size-1.5 rounded-full bg-status-down" aria-hidden="true" />
                                {machine.security}
                            </span>
                        ) : (
                            <span className="font-medium text-fg-faint">–</span>
                        )}
                    </DashTd>
                    <DashTd>
                        {machine.held.length ? (
                            <span className="flex items-center gap-1.5 text-fg-tertiary" title={machine.held.join(', ')}>
                                <Lock className="size-3" strokeWidth={2.2} aria-hidden="true" />
                                {machine.held.length}
                            </span>
                        ) : (
                            <span className="font-medium text-fg-faint">–</span>
                        )}
                    </DashTd>
                    <DashTd className="border-r-0!">
                        {checking.includes(machine.id) ? (
                            <>
                                <SpinnerArc />
                                <span className="text-fg-tertiary">{trans('Checking…')}</span>
                            </>
                        ) : machine.rebootRequired ? (
                            <>
                                <RotateCw className="size-[13px] text-status-pending" strokeWidth={2.2} aria-hidden="true" />
                                <span className="font-medium text-status-pending">{trans('Restart needed')}</span>
                            </>
                        ) : machine.staleServices ? (
                            <>
                                <RotateCw className="size-[13px] text-status-pending" strokeWidth={2.2} aria-hidden="true" />
                                <span className="font-medium text-status-pending">
                                    {machine.staleServices === 1
                                        ? trans('1 service to restart')
                                        : trans(':count services to restart', {
                                              count: String(machine.staleServices),
                                          })}
                                </span>
                            </>
                        ) : (
                            <>
                                <span className={cn('size-1.5 shrink-0 rounded-full', machineOnline(machine) ? 'bg-status-live' : 'bg-fg-muted')} aria-hidden="true" />
                                <span className="text-fg-tertiary">{machineOnline(machine) ? trans('Online') : trans('Offline')}</span>
                            </>
                        )}
                        {machine.checkedAt && mounted ? (
                            <span className="ml-auto text-[12px]/4 text-fg-muted" title={new Date(machine.checkedAt).toLocaleString()}>
                                {trans('checked :when', { when: shortAgo(machine.checkedAt) })}
                            </span>
                        ) : null}
                    </DashTd>
                </DashTr>
            ))}
        </DashTable>
    );
}
