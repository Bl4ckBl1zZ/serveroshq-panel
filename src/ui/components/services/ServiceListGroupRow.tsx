/** resources/js/components/services/ServiceListGroupRow.vue */
import { Ellipsis } from 'lucide-react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashTd from '@/ui/components/dash/DashTd';
import DashTr from '@/ui/components/dash/DashTr';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { bytesLabel } from '@/ui/components/machines/machineFormat';
import type { WorkspaceService } from '@/ui/components/machines/serviceFilters';
import UsageMeter from '@/ui/components/machines/UsageMeter';
import { cpuOf, groupStatus, memoryOf, portsLabel } from '@/ui/components/services/serviceList';
import type { ListMachine } from '@/ui/components/services/serviceList';
import TreeGuide, { TREE_STEP, TreeGuides } from '@/ui/components/services/TreeGuide';
import type { Guide } from '@/ui/components/services/TreeGuide';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { trans } from '@/ui/lib/i18n';
import { SolarPlay as Play, SolarRotateCw as RotateCw, SolarSquare as Square, SolarTrash2 as Trash2 } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';

export type StackAction = 'start' | 'stop' | 'restart' | 'remove';

const NO_GUIDES: Guide[] = [];

export default function ServiceListGroupRow({
    name,
    kind,
    iconUrl = null,
    services,
    groups = 0,
    externals = 0,
    machine,
    machines = 1,
    open,
    guides = NO_GUIDES,
    onToggle,
    onEdit,
    onAddInside,
    onDelete,
    onAction,
    whole = services,
}: {
    name: string;
    kind: 'group' | 'stack';
    iconUrl?: string | null;
    services: WorkspaceService[];
    /** Everything in a stack, also what the page's filters hide: what its menu acts on. */
    whole?: WorkspaceService[];
    /** How many groups sit directly inside this one. */
    groups?: number;
    /** How many external services it holds, the groups inside it included. */
    externals?: number;
    /** The machine its services are on, when they are all on one. */
    machine: ListMachine | undefined;
    /** How many machines its services are on. */
    machines?: number;
    open: boolean;
    /** The tree lines of an outer group, when this one sits inside it. */
    guides?: Guide[];
    onToggle?: () => void;
    /** Set for a group someone may change: its menu. */
    onEdit?: () => void;
    onAddInside?: () => void;
    onDelete?: () => void;
    /** Set for a Compose stack someone may control: its menu. */
    onAction?: (action: StackAction) => void;
}) {
    const offline = machine?.connection === 'offline';
    const status = groupStatus(services, offline);
    const stats = services.map((service) => service.stat);
    const cpu = offline ? null : cpuOf(stats);
    const memory = offline ? null : memoryOf(stats, machine?.memoryBytes ?? null);
    const ports = portsLabel(services.flatMap((service) => service.ports));
    const count = services.length + externals;
    const anyRunning = whole.some((service) => service.status === 'running');
    const allRunning = whole.every((service) => service.status === 'running');
    const actionable = onAction && kind === 'stack' && !offline && services.length > 0;
    const machineLabel = machines > 1 ? trans(':count machines', { count: String(machines) }) : machines === 0 ? (externals > 0 ? trans('External') : '') : machine?.name;

    return (
        <DashTr
            clickable
            className="bg-surface-card-footer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)"
            tabIndex={0}
            aria-expanded={open}
            onClick={() => onToggle?.()}
            onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onToggle?.();
                }
            }}
        >
            <DashTd first height={47.5} className="relative">
                <TreeGuides guides={guides} height={47.5} />
                {open && count ? <TreeGuide kind="start" depth={guides.length} height={47.5} /> : null}
                <span className="-ml-1 flex min-w-0 items-center gap-2" style={guides.length ? { paddingLeft: TREE_STEP * guides.length } : undefined}>
                    <FilledIcon name={open ? 'chevron-down' : 'chevron-right'} size={14} className="text-fg-muted" />
                    <span
                        className="flex size-[26px] shrink-0 items-center justify-center overflow-hidden rounded-[7px] border-[0.5px] border-edge-strong bg-surface-badge shadow-tile dark:border-[#383838]"
                        aria-hidden="true"
                    >
                        {iconUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={iconUrl} alt="" className="size-full object-cover" />
                        ) : kind === 'stack' ? (
                            <BrandLogo name="docker" size={15} />
                        ) : (
                            <FilledIcon name="folder-fill" size={15} className="text-fg-tertiary" />
                        )}
                    </span>
                    <span className="flex min-w-0 flex-col">
                        <span className="truncate font-medium tracking-[-0.005em] text-fg-primary">{name}</span>
                        <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                            {kind === 'stack'
                                ? services.length === 1
                                    ? trans('Compose stack · 1 service')
                                    : trans('Compose stack · :count services', {
                                          count: String(services.length),
                                      })
                                : groups > 0
                                  ? trans(':groups · :services', {
                                        groups: groups === 1 ? trans('1 group') : trans(':count groups', { count: String(groups) }),
                                        services: count === 1 ? trans('1 service') : trans(':count services', { count: String(count) }),
                                    })
                                  : count === 1
                                    ? trans('Group · 1 service')
                                    : trans('Group · :count services', {
                                          count: String(count),
                                      })}
                        </span>
                    </span>
                </span>
            </DashTd>
            <DashTd height={47.5}>
                {services.length ? (
                    <>
                        <span className={cn('size-1.5 shrink-0 rounded-full', status.dot)} />
                        <span className={cn('tracking-[-0.005em]', status.tone)}>{status.label}</span>
                    </>
                ) : (
                    <span className="text-fg-faint">–</span>
                )}
            </DashTd>
            <DashTd height={47.5}>
                <span className={cn('truncate tracking-[-0.005em]', (offline || machines !== 1) && 'text-fg-muted')}>{machineLabel}</span>
            </DashTd>
            <DashTd height={47.5}>
                {cpu !== null ? (
                    <UsageMeter percent={Math.min(100, cpu)} className="gap-2!">
                        <span className="text-fg-primary">{cpu}%</span>
                    </UsageMeter>
                ) : (
                    <span className="text-fg-faint">–</span>
                )}
            </DashTd>
            <DashTd height={47.5}>
                {memory ? (
                    <UsageMeter percent={memory.percent} className="gap-2!">
                        <span className="text-fg-primary">{bytesLabel(memory.used)}</span>
                    </UsageMeter>
                ) : (
                    <span className="text-fg-faint">–</span>
                )}
            </DashTd>
            <DashTd height={47.5}>
                {ports.shown ? (
                    <span className="truncate font-ui-mono text-[12px]/4 text-fg-secondary">
                        {ports.shown}
                        {ports.more ? ' +' + ports.more : null}
                    </span>
                ) : (
                    <span className="text-fg-faint">–</span>
                )}
            </DashTd>
            <DashTd height={47.5} className="border-r-0!">
                {onEdit || actionable ? (
                    <span className="ml-auto flex items-center opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 has-data-[state=open]:opacity-100">
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <button
                                    type="button"
                                    className="flex size-7 cursor-pointer items-center justify-center rounded-md text-fg-muted hover:bg-surface-raised hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                    aria-label={trans('Actions for :name', { name })}
                                    onClick={(event) => event.stopPropagation()}
                                    onKeyDown={(event) => event.stopPropagation()}
                                >
                                    <Ellipsis className="size-4" />
                                </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent className="ds-modal min-w-44 font-ui" align="end" onClick={(event) => event.stopPropagation()}>
                                {actionable ? (
                                    <>
                                        {!allRunning ? (
                                            <DropdownMenuItem onSelect={() => onAction('start')}>
                                                <Play className="size-4" strokeWidth={1.75} />
                                                {trans('Start all')}
                                            </DropdownMenuItem>
                                        ) : null}
                                        {anyRunning ? (
                                            <>
                                                <DropdownMenuItem onSelect={() => onAction('restart')}>
                                                    <RotateCw className="size-4" strokeWidth={1.75} />
                                                    {trans('Restart all')}
                                                </DropdownMenuItem>
                                                <DropdownMenuItem onSelect={() => onAction('stop')}>
                                                    <Square className="size-4" strokeWidth={1.75} />
                                                    {trans('Stop all')}
                                                </DropdownMenuItem>
                                            </>
                                        ) : null}
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem className="text-(--ds-red) focus:bg-(--ds-red)/10 focus:text-(--ds-red)" onSelect={() => onAction('remove')}>
                                            <Trash2 className="size-4 text-current" strokeWidth={1.75} />
                                            {trans('Remove stack…')}
                                        </DropdownMenuItem>
                                    </>
                                ) : null}
                                {onEdit ? <DropdownMenuItem onSelect={() => onEdit()}>{trans('Edit group')}</DropdownMenuItem> : null}
                                {onAddInside ? <DropdownMenuItem onSelect={() => onAddInside()}>{trans('New group inside')}</DropdownMenuItem> : null}
                                {onDelete ? (
                                    <DropdownMenuItem className="text-status-down" onSelect={() => onDelete()}>
                                        {trans('Delete group')}
                                    </DropdownMenuItem>
                                ) : null}
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </span>
                ) : null}
            </DashTd>
        </DashTr>
    );
}
