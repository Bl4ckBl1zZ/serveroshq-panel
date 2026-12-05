/** resources/js/components/machines/MachineGroupRow.vue */
import { ChevronRight, Ellipsis } from 'lucide-react';
import CpuBar from '@/ui/components/machines/CpuBar';
import type { Machine, MachineColumns } from '@/ui/components/machines/machines';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { fixed } from '@/ui/lib/formatting';
import { trans } from '@/ui/lib/i18n';
import { SolarFolder as Folder, SolarFolderOpen as FolderOpen, SolarPencil as Pencil, SolarTrash2 as Trash2 } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';

export default function MachineGroupRow({
    name,
    machines,
    columns,
    expanded,
    canManage,
    panelId,
    onToggle,
    onEdit,
    onDelete,
}: {
    name: string;
    machines: Machine[];
    columns: MachineColumns;
    expanded: boolean;
    canManage: boolean;
    panelId: string;
    onToggle?: () => void;
    onEdit?: () => void;
    onDelete?: () => void;
}) {
    const online = machines.filter((m) => ['online', 'degraded', 'demo'].includes(m.connection ?? 'demo')).length;

    const status = (() => {
        const total = machines.length;

        if (total === 0) return { dot: 'bg-(--ds-text-faint)', label: trans('Empty') };
        if (online === total) return { dot: 'bg-(--ds-green)', label: trans('All online') };
        if (online === 0) return { dot: 'bg-(--ds-red)', label: trans('All offline') };

        return {
            dot: 'bg-(--ds-amber)',
            label: trans(':online of :total online', { online: String(online), total: String(total) }),
        };
    })();

    const providers = [...new Set(machines.map((m) => m.provider))].join(', ');

    const services = machines.reduce((sum, m) => sum + (m.services ?? 0), 0);

    const memory = (() => {
        const mb = machines.reduce((sum, m) => sum + (m.memoryMb ?? 0), 0);

        return mb ? `${fixed(mb / 1024)} GiB` : '—';
    })();

    const backups = (() => {
        const never = machines.filter((m) => m.lastBackup === trans('Never')).length;

        if (!machines.length) return '—';

        return never ? trans(':never never backed up', { never: String(never) }) : trans('All backed up');
    })();

    const cpu = (() => {
        const known = machines.map((m) => m.cpu).filter((value): value is number => value !== null);

        return known.length ? Math.round(known.reduce((sum, value) => sum + value, 0) / known.length) : null;
    })();

    return (
        <div
            className={cn(
                'flex h-13 cursor-pointer items-center border-b border-(--ds-divider) px-4 font-ui text-[13px]/4 text-(--ds-text-strong) transition-colors select-none hover:bg-(--ds-row-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)',
                expanded && 'bg-(--ds-subtle)',
            )}
            role="row"
            tabIndex={0}
            aria-expanded={expanded}
            aria-controls={panelId}
            onClick={() => onToggle?.()}
            onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onToggle?.();
                }
            }}
        >
            <div className={cn(columns.machine, 'flex items-center gap-2.5')} role="cell">
                <ChevronRight className={cn('size-4 shrink-0 text-(--ds-text-muted) transition-transform duration-200', expanded && 'rotate-90')} aria-hidden="true" />
                <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-(--ds-border) bg-(--ds-card) text-(--ds-text-secondary)" aria-hidden="true">
                    {expanded ? <FolderOpen className="size-3.5" strokeWidth={1.75} /> : <Folder className="size-3.5" strokeWidth={1.75} />}
                </span>
                <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-[13.5px]/4 font-medium text-(--ds-text)">{name}</span>
                    <span className="text-[11px]/4 text-(--ds-text-faint)">
                        {machines.length} {machines.length === 1 ? trans('machine') : trans('machines')}
                    </span>
                </div>
            </div>

            <div className={cn(columns.environment, 'flex items-center gap-1.75')} role="cell">
                <span className={cn('size-1.5 shrink-0 rounded-full', status.dot)} />
                {status.label}
            </div>

            <div className={cn(columns.provider, 'truncate pr-2')} role="cell">
                {providers || '—'}
            </div>
            <div className={columns.services} role="cell">
                {services}
            </div>
            <div className={columns.memory} role="cell">
                {memory}
            </div>

            <div className={cn(columns.cpu, 'flex items-center')} role="cell">
                {cpu !== null ? <CpuBar cpu={cpu} themed /> : <span className="text-(--ds-text-faint)">—</span>}
            </div>

            <div className={cn(columns.lastBackup, 'text-(--ds-text-faint)')} role="cell">
                {backups}
            </div>

            <div className={cn('flex justify-end text-(--ds-text-muted)', columns.actions)} role="cell">
                {canManage ? (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <button
                                type="button"
                                className="-mr-1.5 flex size-7 cursor-pointer items-center justify-center rounded-md hover:bg-(--ds-hover) hover:text-(--ds-text) focus-visible:outline-2 focus-visible:outline-(--ds-ring) data-[state=open]:bg-(--ds-hover) data-[state=open]:text-(--ds-text)"
                                aria-label={trans('Actions for :name', { name: String(name) })}
                                onClick={(event) => event.stopPropagation()}
                                onKeyDown={(event) => {
                                    if (event.key === 'Enter') event.stopPropagation();
                                }}
                            >
                                <Ellipsis className="size-4" />
                            </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent className="ds-modal min-w-44 font-ui" align="end" onClick={(event) => event.stopPropagation()}>
                            <DropdownMenuItem onSelect={() => onEdit?.()}>
                                <Pencil className="size-4" strokeWidth={1.75} />
                                {trans('Edit group') + ' '}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem className="text-(--ds-red) focus:bg-(--ds-red)/10 focus:text-(--ds-red)" onSelect={() => onDelete?.()}>
                                <Trash2 className="size-4 text-current" strokeWidth={1.75} />
                                {trans('Delete group') + ' '}
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                ) : null}
            </div>
        </div>
    );
}
