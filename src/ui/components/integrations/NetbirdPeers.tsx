/** resources/js/components/integrations/NetbirdPeers.vue */
import { useState } from 'react';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import DashTray from '@/ui/components/dash/DashTray';
import FilterPills from '@/ui/components/dash/FilterPills';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { NetbirdAccount } from '@/ui/components/integrations/netbird';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';

type Filter = 'all' | 'machines' | 'other';

export default function NetbirdPeers({ account }: { account: NetbirdAccount | undefined }) {
    const [filter, setFilter] = useState<Filter>('all');
    const peers = account?.peers ?? [];
    const linked = peers.filter((peer) => peer.machine);
    const shown = filter === 'machines' ? linked : filter === 'other' ? peers.filter((peer) => !peer.machine) : peers;
    const pills = [
        { value: 'all' as const, label: trans('All'), count: peers.length },
        { value: 'machines' as const, label: trans('Machines'), count: linked.length },
        { value: 'other' as const, label: trans('Not in ServerOS'), count: peers.length - linked.length },
    ];
    const meta = peers.length === 1 ? trans('1 peer') : trans(':count peers', { count: String(peers.length) });

    return (
        <DashTray
            icon="globe-fill"
            title={trans('Peers')}
            meta={meta}
            panelClass="py-0.5"
            actions={account && peers.length ? <FilterPills value={filter} onValueChange={setFilter} options={pills} label={trans('Show')} className="max-sm:hidden" /> : null}
        >
            {account === undefined ? (
                <div className="flex flex-col" role="status" aria-label={trans('Loading peers')}>
                    {[1, 2, 3].map((n) => (
                        <div key={n} className="flex items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 first:border-t-0">
                            <span className="h-3 w-28 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                            <span className="h-3 w-44 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                        </div>
                    ))}
                </div>
            ) : (
                <>
                    {account.error ? (
                        <p className="border-b-[0.5px] border-edge-tray-panel px-3.5 py-2.5 text-[12.5px]/[18px] text-status-down" role="alert">
                            {account.error} {trans('This is the list from the last time it worked.')}
                        </p>
                    ) : null}
                    {shown.length ? (
                        <DashTable
                            className="border-t-[0.5px] border-edge-tray-panel first:border-t-0"
                            head={
                                <>
                                    <DashTh icon="globe-fill" fill first>
                                        {trans('Peer')}
                                    </DashTh>
                                    <DashTh icon="code-fill" width={150} className="max-md:hidden">
                                        {trans('Address')}
                                    </DashTh>
                                    <DashTh icon="machines-fill" width={170} className="border-r-0!">
                                        {trans('Machine')}
                                    </DashTh>
                                </>
                            }
                        >
                            {shown.map((peer) => (
                                <DashTr key={peer.id}>
                                    <DashTd first height={52}>
                                        <span className="flex min-w-0 items-center gap-2">
                                            <span
                                                className={cn('size-1.5 shrink-0 rounded-full', peer.online ? 'bg-status-live' : 'bg-status-stopped')}
                                                title={peer.online ? trans('Connected') : trans('Not connected')}
                                            />
                                            <span className="sr-only">{peer.online ? trans('Connected') : trans('Not connected')}</span>
                                            <span className="flex min-w-0 flex-col">
                                                <span className="truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{peer.hostname || peer.name}</span>
                                                <span className="truncate text-[12px]/4 text-fg-muted" suppressHydrationWarning>
                                                    {[peer.name, peer.os, peer.online ? null : peer.lastSeen ? trans('seen :when', { when: timeAgo(peer.lastSeen) }) : null]
                                                        .filter(Boolean)
                                                        .join(' · ')}
                                                </span>
                                                <span className="font-ui-mono text-[11.5px]/4 text-fg-tertiary md:hidden">{peer.address ?? '–'}</span>
                                            </span>
                                        </span>
                                    </DashTd>
                                    <DashTd className="max-md:hidden">
                                        <span className="truncate font-ui-mono text-[11.5px]/4 text-fg-tertiary">{peer.address ?? '–'}</span>
                                    </DashTd>
                                    <DashTd className="border-r-0!">
                                        <span className="flex w-full justify-end">
                                            {peer.machine ? (
                                                <Link
                                                    href={workspacePath(peer.machine.href)}
                                                    className="flex max-w-full items-center gap-1.5 rounded-[6px] px-1.5 py-0.5 text-[13px]/5 text-fg-secondary hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                                    title={trans('This is :machine', { machine: peer.machine.name })}
                                                >
                                                    <FilledIcon name="machines-fill" size={14} className="text-fg-muted" />
                                                    <span className="truncate">{peer.machine.name}</span>
                                                    <FilledIcon name="chevron-right" size={13} className="text-fg-muted" />
                                                </Link>
                                            ) : (
                                                <span className="text-[12px]/4 text-fg-muted">{trans('Not in ServerOS')}</span>
                                            )}
                                        </span>
                                    </DashTd>
                                </DashTr>
                            ))}
                        </DashTable>
                    ) : (
                        <p className="px-3.5 py-3 text-[13px]/5 text-fg-muted">{peers.length ? trans('Nothing here with this filter.') : trans('No peers on this account yet.')}</p>
                    )}
                </>
            )}
        </DashTray>
    );
}
