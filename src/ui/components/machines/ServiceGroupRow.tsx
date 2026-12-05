/** resources/js/components/machines/ServiceGroupRow.vue */
import { ChevronRight, Ellipsis } from 'lucide-react';
import { Tooltip as TooltipPrimitive } from 'radix-ui';
import type { CSSProperties } from 'react';
import CpuBar from '@/ui/components/machines/CpuBar';
import { bytes, serviceColumns, serviceColumnsWithMachine, status, statusGroup, uptime } from '@/ui/components/machines/serviceFormat';
import type { Service, ServiceStat } from '@/ui/components/machines/serviceFormat';
import ServiceLogo from '@/ui/components/machines/ServiceLogo';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { trans } from '@/ui/lib/i18n';
import { SolarFolder as Folder, SolarFolderPlus as FolderPlus, SolarPencil as Pencil, SolarTrash2 as Trash2 } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';

export default function ServiceGroupRow({
    name,
    kind,
    services,
    stats,
    expanded,
    canManage,
    iconUrl,
    groups = 0,
    machineName,
    depth = 0,
    onToggle,
    onEdit,
    onDelete,
    onAddInside,
    onKeep,
}: {
    name: string;
    kind: 'group' | 'stack';
    services: Service[];
    stats: Record<string, ServiceStat>;
    expanded: boolean;
    canManage: boolean;
    iconUrl?: string | null;
    /** How many groups sit directly inside this one. */
    groups?: number;
    machineName?: string;
    /** How many groups deep the row sits. */
    depth?: number;
    onToggle?: () => void;
    onEdit?: () => void;
    onDelete?: () => void;
    onAddInside?: () => void;
    onKeep?: () => void;
}) {
    const panelId = `group-${kind}-${name.replace(/\W+/g, '-')}`;

    const counts = { running: 0, stopped: 0, problems: 0 };
    for (const service of services) {
        counts[statusGroup(service)]++;
    }

    const summary = (() => {
        const total = services.length;
        const { running, problems } = counts;

        if (total === 0) return { dot: 'bg-(--ds-text-faint)', label: trans('Empty') };
        if (problems > 0) return { dot: 'bg-(--ds-red)', label: trans(':count failing', { count: String(problems) }) };
        if (running === total) return { dot: 'bg-(--ds-green)', label: trans('All running') };
        if (running === 0) return { dot: 'bg-(--ds-text-faint)', label: trans('Stopped') };

        return { dot: 'bg-(--ds-amber)', label: trans(':running of :total up', { running: String(running), total: String(total) }) };
    })();

    const live = services.map((service) => stats[service.key]).filter((stat): stat is ServiceStat => !!stat);

    const cpu = (() => {
        const values = live.map((stat) => stat.cpu).filter((value): value is number => value !== null);

        return values.length ? Math.round(values.reduce((sum, v) => sum + v, 0)) : null;
    })();

    const memory = (() => {
        const values = live.map((stat) => stat.memUsed).filter((value): value is number => value !== null);

        return values.length ? values.reduce((sum, v) => sum + v, 0) : null;
    })();

    const startedAt = (() => {
        const values = live.map((stat) => stat.startedAt).filter((value): value is number => !!value);

        return values.length ? Math.max(...values) : null;
    })();

    const lead = (() => {
        const lower = name.toLowerCase();
        const isApp = (s: Service) => !['database', 'cache'].includes(s.kind);

        return services.find((s) => isApp(s) && s.name.toLowerCase().includes(lower)) ?? services.find(isApp) ?? services[0] ?? null;
    })();

    const ports = [...new Set(services.flatMap((service) => service.ports))].sort((a, b) => a - b);

    return (
        <div
            className={cn(
                'cursor-pointer py-2.5 pr-4 pl-4 text-left text-[13px]/4 transition-colors select-none hover:bg-(--ds-row-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)',
                machineName === undefined ? serviceColumns : serviceColumnsWithMachine,
                expanded ? 'bg-(--ds-subtle)' : '',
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
            <span className="flex min-w-0 items-center gap-2" style={depth > 0 ? { paddingLeft: 22 * depth } : undefined} role="cell">
                <ChevronRight className={cn('-ml-1 size-3.5 shrink-0 text-(--ds-text-muted) transition-transform duration-200', expanded && 'rotate-90')} aria-hidden="true" />
                <TooltipPrimitive.Provider delayDuration={250} disableHoverableContent>
                    <TooltipPrimitive.Root>
                        <TooltipPrimitive.Trigger asChild>
                            <span className="flex min-w-0 items-center gap-3">
                                <span className="relative shrink-0" aria-hidden="true">
                                    {lead || iconUrl ? (
                                        <ServiceLogo name={lead?.name ?? name} kind={lead?.kind} serviceKey={lead?.key} image={lead?.details?.image} iconUrl={iconUrl ?? lead?.icon} />
                                    ) : (
                                        <span className="flex size-9 items-center justify-center rounded-lg border border-(--ds-border-strong) bg-(--ds-surface) text-(--ds-text-muted)">
                                            <Folder className="size-4" strokeWidth={1.75} />
                                        </span>
                                    )}
                                    {services.length > 1 ? (
                                        <span className="absolute -right-1.5 -bottom-1 flex h-4 min-w-4 items-center justify-center rounded-full border border-(--ds-border-strong) bg-(--ds-card) px-1 text-[10px]/3 font-semibold text-(--ds-text-secondary) tabular-nums">
                                            {services.length}
                                        </span>
                                    ) : null}
                                </span>
                                <span className="flex min-w-0 flex-col gap-0.5">
                                    <span className="truncate font-medium">{name}</span>
                                    <span className="truncate text-xs text-(--ds-text-muted)">
                                        {services.length} {services.length === 1 ? trans('service') : trans('services')} · {kind === 'stack' ? trans('Compose stack') : trans('group')}
                                        {groups > 0 ? ` · ${groups === 1 ? trans('1 group') : trans(':count groups', { count: String(groups) })}` : null}
                                    </span>
                                </span>
                            </span>
                        </TooltipPrimitive.Trigger>
                        <TooltipPrimitive.Portal>
                            {services.length ? (
                                <TooltipPrimitive.Content
                                    side="bottom"
                                    align="start"
                                    sideOffset={6}
                                    className="group-peek ds-modal z-50 w-72 rounded-[10px] p-1 font-ui text-(--ds-text)"
                                    // The app's CSS (.group-peek) reads reka's name for the origin.
                                    style={{ '--reka-tooltip-content-transform-origin': 'var(--radix-tooltip-content-transform-origin)' } as CSSProperties}
                                >
                                    <ul className="flex flex-col">
                                        {services.map((service, index) => (
                                            <li key={service.key} className="group-peek-item flex items-center gap-2.5 rounded-md px-2 py-1.5" style={{ '--i': index } as CSSProperties}>
                                                <ServiceLogo
                                                    name={service.name}
                                                    kind={service.kind}
                                                    serviceKey={service.key}
                                                    image={service.details?.image}
                                                    iconUrl={service.icon}
                                                    className="size-6! rounded-md! [&_svg]:size-3.5!"
                                                />
                                                <span className="flex min-w-0 grow flex-col">
                                                    <span className="truncate text-xs/4 font-medium">{service.label ?? service.app ?? service.name}</span>
                                                    <span className="truncate text-[11px]/4 text-(--ds-text-muted)">
                                                        {service.kind}
                                                        {service.ports.length ? (
                                                            <>
                                                                {' · '}
                                                                <span className="font-ui-mono">{service.ports.map((p) => `:${p}`).join(' ')}</span>
                                                            </>
                                                        ) : null}
                                                    </span>
                                                </span>
                                                <span className={cn('size-1.5 shrink-0 rounded-full', status(service).dot)} title={status(service).label} />
                                            </li>
                                        ))}
                                    </ul>
                                </TooltipPrimitive.Content>
                            ) : null}
                        </TooltipPrimitive.Portal>
                    </TooltipPrimitive.Root>
                </TooltipPrimitive.Provider>
            </span>

            {machineName !== undefined ? (
                <span className="hidden truncate text-(--ds-text-secondary) md:block" role="cell">
                    {machineName}
                </span>
            ) : null}

            <span className="hidden items-center gap-1.75 md:flex" role="cell">
                <span className={cn('size-1.5 shrink-0 rounded-full', summary.dot)} />
                {summary.label}
            </span>

            <span className="hidden min-w-0 items-center gap-2 md:flex" role="cell">
                {cpu !== null ? <CpuBar cpu={Math.min(100, cpu)} themed /> : <span className="text-(--ds-text-faint)">–</span>}
            </span>

            <span className="hidden tabular-nums md:block" role="cell">
                {bytes(memory)}
            </span>

            <span className="hidden tabular-nums md:block" role="cell" suppressHydrationWarning>
                {uptime(startedAt)}
            </span>

            <span className="hidden truncate font-ui-mono text-xs text-(--ds-text-secondary) md:block" role="cell" title={ports.map((p) => `:${p}`).join(' ')}>
                {ports.length ? ports.map((p) => `:${p}`).join(' ') : '–'}
            </span>

            <span className="flex items-center justify-end" role="cell">
                {canManage ? (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <button
                                type="button"
                                className="-mr-1.5 flex size-7 cursor-pointer items-center justify-center rounded-md text-(--ds-text-muted) hover:bg-(--ds-hover) hover:text-(--ds-text) focus-visible:outline-2 focus-visible:outline-(--ds-ring) data-[state=open]:bg-(--ds-hover)"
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
                            {kind === 'group' ? (
                                <>
                                    <DropdownMenuItem onSelect={() => onEdit?.()}>
                                        <Pencil className="size-4" strokeWidth={1.75} />
                                        {trans('Edit group') + ' '}
                                    </DropdownMenuItem>
                                    {onAddInside ? (
                                        <DropdownMenuItem onSelect={() => onAddInside()}>
                                            <FolderPlus className="size-4" strokeWidth={1.75} />
                                            {trans('New group inside')}
                                        </DropdownMenuItem>
                                    ) : null}
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem className="text-(--ds-red) focus:bg-(--ds-red)/10 focus:text-(--ds-red)" onSelect={() => onDelete?.()}>
                                        <Trash2 className="size-4 text-current" strokeWidth={1.75} />
                                        {trans('Delete group') + ' '}
                                    </DropdownMenuItem>
                                </>
                            ) : (
                                <DropdownMenuItem onSelect={() => onKeep?.()}>
                                    <Folder className="size-4" strokeWidth={1.75} />
                                    {trans('Save as a group') + ' '}
                                </DropdownMenuItem>
                            )}
                        </DropdownMenuContent>
                    </DropdownMenu>
                ) : null}
            </span>
        </div>
    );
}
