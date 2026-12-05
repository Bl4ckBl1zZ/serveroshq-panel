/** resources/js/components/services/ServiceListGroupRow.vue */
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
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

const NO_GUIDES: Guide[] = [];

export default function ServiceListGroupRow({
    name,
    kind,
    iconUrl = null,
    services,
    groups = 0,
    machine,
    open,
    guides = NO_GUIDES,
    onToggle,
}: {
    name: string;
    kind: 'group' | 'stack';
    iconUrl?: string | null;
    services: WorkspaceService[];
    /** How many groups sit directly inside this one. */
    groups?: number;
    machine: ListMachine | undefined;
    open: boolean;
    /** The tree lines of an outer group, when this one sits inside it. */
    guides?: Guide[];
    onToggle?: () => void;
}) {
    const offline = machine?.connection === 'offline';
    const status = groupStatus(services, offline);
    const stats = services.map((service) => service.stat);
    const cpu = offline ? null : cpuOf(stats);
    const memory = offline ? null : memoryOf(stats, machine?.memoryBytes ?? null);
    const ports = portsLabel(services.flatMap((service) => service.ports));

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
                {open && services.length ? <TreeGuide kind="start" depth={guides.length} height={47.5} /> : null}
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
                                        services: services.length === 1 ? trans('1 service') : trans(':count services', { count: String(services.length) }),
                                    })
                                  : services.length === 1
                                    ? trans('Group · 1 service')
                                    : trans('Group · :count services', {
                                          count: String(services.length),
                                      })}
                        </span>
                    </span>
                </span>
            </DashTd>
            <DashTd height={47.5}>
                <span className={cn('size-1.5 shrink-0 rounded-full', status.dot)} />
                <span className={cn('tracking-[-0.005em]', status.tone)}>{status.label}</span>
            </DashTd>
            <DashTd height={47.5}>
                <span className={cn('truncate tracking-[-0.005em]', offline && 'text-fg-muted')}>{machine?.name}</span>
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
            <DashTd height={47.5} className="border-r-0!" />
        </DashTr>
    );
}
