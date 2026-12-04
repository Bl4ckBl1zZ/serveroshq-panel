/** resources/js/components/backups/DestinationsTable.vue */
import { CircleCheck, CircleX, Ellipsis, LoaderCircle, Pencil, RotateCw, Trash2 } from 'lucide-react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import TintBadge from '@/ui/components/summary/TintBadge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { workspacePath } from '@/ui/lib/workspaceRoute';
import { destinationKind, size } from './backups';
import type { Destination } from './backups';

export default function DestinationsTable({
    destinations,
    canManage,
    onEdit,
    onRemove,
    onRetry,
}: {
    destinations: Destination[];
    canManage: boolean;
    onEdit?: (destination: Destination) => void;
    onRemove?: (destination: Destination) => void;
    onRetry?: (destination: Destination) => void;
}) {
    return (
        <DashTable
            head={
                <>
                    <DashTh icon="database-fill" width={320} first>
                        {trans('Destination')}
                    </DashTh>
                    <DashTh icon="table-fill" width={180}>
                        {trans('Kind')}
                    </DashTh>
                    <DashTh icon="activity-fill" width={220}>
                        {trans('Status')}
                    </DashTh>
                    <DashTh icon="machines-fill" width={140}>
                        {trans('Used by')}
                    </DashTh>
                    <DashTh icon="zip-fill" width={110}>
                        {trans('Stored')}
                    </DashTh>
                    <DashTh fill className="border-r-0!" />
                </>
            }
        >
            {destinations.map((destination) => {
                const kind = destinationKind(destination);

                return (
                    <DashTr key={destination.id}>
                        <DashTd first>
                            {kind.logo ? <BrandLogo name={kind.logo} /> : <FilledIcon name="database-fill" className="text-fg-muted" />}
                            <span className="truncate font-medium tracking-[-0.01em] text-fg-primary">{destination.name}</span>
                            <span className="truncate font-ui-mono text-[11.5px]/4 text-fg-faint">{destination.where}</span>
                        </DashTd>
                        <DashTd>
                            <span className="truncate">{kind.label}</span>
                            {destination.madeBy ? (
                                <Link
                                    href={workspacePath(destination.madeBy.href)}
                                    className="truncate text-[12px]/4 text-fg-muted hover:text-fg-primary hover:underline"
                                    title={trans('Set up through :account', { account: destination.madeBy.label })}
                                >
                                    {trans('Managed')}
                                </Link>
                            ) : null}
                        </DashTd>
                        <DashTd>
                            {destination.status === 'ready' ? (
                                <TintBadge tone="green" icon={CircleCheck} label={trans('Ready')} />
                            ) : destination.status === 'setting_up' ? (
                                <TintBadge tone="blue" icon={LoaderCircle} spin label={trans('Setting up')} />
                            ) : (
                                <>
                                    <TintBadge tone="red" icon={CircleX} label={trans('Failed')} />
                                    {destination.statusMessage ? (
                                        <span className="truncate text-[12px]/4 text-fg-tertiary" title={destination.statusMessage}>
                                            {destination.statusMessage}
                                        </span>
                                    ) : null}
                                </>
                            )}
                        </DashTd>
                        <DashTd>
                            <span className="tabular-nums">{destination.machines === 1 ? trans('1 machine') : trans(':count machines', { count: String(destination.machines) })}</span>
                        </DashTd>
                        <DashTd>
                            {destination.stored ? (
                                <span className="font-ui-mono text-[12px]/4 text-fg-secondary">{size(destination.stored)}</span>
                            ) : (
                                <span className="font-medium text-fg-faint">–</span>
                            )}
                        </DashTd>
                        <DashTd className="border-r-0! [&>div]:justify-end">
                            {canManage ? (
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <button
                                            type="button"
                                            className="flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-fg-muted hover:bg-surface-raised hover:text-fg-secondary focus-visible:outline-2 focus-visible:outline-(--ds-ring) data-[state=open]:bg-surface-raised"
                                            aria-label={trans('Actions for :name', { name: destination.name })}
                                        >
                                            <Ellipsis className="size-4" strokeWidth={2} />
                                        </button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="min-w-40 font-ui">
                                        {destination.status === 'failed' && destination.type === 'machine' ? (
                                            <DropdownMenuItem onSelect={() => onRetry?.(destination)}>
                                                <RotateCw className="size-4" strokeWidth={1.75} />
                                                {trans('Retry setup')}
                                            </DropdownMenuItem>
                                        ) : null}
                                        <DropdownMenuItem onSelect={() => onEdit?.(destination)}>
                                            <Pencil className="size-4" strokeWidth={1.75} />
                                            {trans('Edit')}
                                        </DropdownMenuItem>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem className="text-status-down focus:text-status-down" onSelect={() => onRemove?.(destination)}>
                                            <Trash2 className="size-4 text-current" strokeWidth={1.75} />
                                            {trans('Remove')}
                                        </DropdownMenuItem>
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
