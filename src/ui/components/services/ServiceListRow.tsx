/** resources/js/components/services/ServiceListRow.vue */
import { Ellipsis } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { MouseEvent } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashTd from '@/ui/components/dash/DashTd';
import DashTr from '@/ui/components/dash/DashTr';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { bytesLabel } from '@/ui/components/machines/machineFormat';
import type { WorkspaceService } from '@/ui/components/machines/serviceFilters';
import { isManaged } from '@/ui/components/machines/serviceFormat';
import UsageMeter from '@/ui/components/machines/UsageMeter';
import { cpuOf, displayName, logoName, memoryOf, portsLabel, serviceStatus, subtitle } from '@/ui/components/services/serviceList';
import type { ListMachine } from '@/ui/components/services/serviceList';
import { TREE_STEP, TreeGuides } from '@/ui/components/services/TreeGuide';
import type { Guide } from '@/ui/components/services/TreeGuide';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

const NO_GUIDES: Guide[] = [];

export default function ServiceListRow({
    service,
    machine,
    href,
    guides = NO_GUIDES,
    canManage = false,
    adopting = false,
    onOpen,
    onAdopt,
    onHide,
}: {
    service: WorkspaceService;
    machine: ListMachine | undefined;
    href: string;
    guides?: Guide[];
    canManage?: boolean;
    adopting?: boolean;
    onOpen?: (event: MouseEvent) => void;
    onAdopt?: () => void;
    onHide?: (hidden: boolean) => void;
}) {
    const offline = machine?.connection === 'offline';
    const managed = isManaged(service);
    const name = displayName(service, guides.length > 0);
    // Read the clock after mount, so the server and the first browser render agree.
    const [now, setNow] = useState<number | null>(null);
    useEffect(() => {
        const start = setTimeout(() => setNow(Date.now()));

        return () => clearTimeout(start);
    }, []);
    const status = serviceStatus(service, offline, now);
    const cpu = offline ? null : cpuOf([service.stat]);
    const memory = offline ? null : memoryOf([service.stat], machine?.memoryBytes ?? null);
    const ports = portsLabel(service.ports, 3);
    const quiet = offline || !!service.hidden;

    return (
        <DashTr clickable onClick={(event) => onOpen?.(event)}>
            <DashTd first height={51.5} className="relative">
                <TreeGuides guides={guides} />
                <span className="flex min-w-0 items-center gap-2" style={guides.length ? { paddingLeft: TREE_STEP * guides.length } : undefined}>
                    <BrandLogo name={logoName(service)} src={service.icon} size={20} />
                    <span className="flex min-w-0 flex-col">
                        <span className="flex min-w-0 items-center gap-1.5">
                            <Link
                                href={href}
                                className={cn('truncate tracking-[-0.005em] focus-visible:underline focus-visible:outline-none', quiet ? 'text-fg-muted' : 'text-fg-primary')}
                                title={name === service.name ? undefined : service.name}
                                onClick={(event) => event.stopPropagation()}
                            >
                                {name}
                            </Link>
                            {!managed ? (
                                <span className="flex h-[18px] shrink-0 items-center rounded-[9px] border-[0.5px] border-edge-strong bg-surface-badge px-1.5 text-[11px]/3.5 font-medium text-fg-secondary dark:border-[#383838]">
                                    {trans('Found')}
                                </span>
                            ) : null}
                        </span>
                        <span className="truncate font-ui-mono text-[11px]/3.5 text-fg-faint">{subtitle(service, offline)}</span>
                    </span>
                </span>
                {canManage ? (
                    <span className="absolute top-1/2 right-3 -translate-y-1/2 opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 has-data-[state=open]:opacity-100">
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <button
                                    type="button"
                                    className="flex size-7 cursor-pointer items-center justify-center rounded-md text-fg-muted hover:bg-surface-raised hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                    aria-label={trans('Actions for :name', { name })}
                                    onClick={(event) => event.stopPropagation()}
                                >
                                    <Ellipsis className="size-4" />
                                </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent className="ds-modal min-w-44 font-ui" align="end" onClick={(event) => event.stopPropagation()}>
                                <DropdownMenuItem asChild>
                                    <Link href={href}>{trans('Open')}</Link>
                                </DropdownMenuItem>
                                {!managed && !offline ? (
                                    <DropdownMenuItem disabled={adopting} onSelect={() => onAdopt?.()}>
                                        {trans('Adopt service')}
                                    </DropdownMenuItem>
                                ) : null}
                                <DropdownMenuItem onSelect={() => onHide?.(!service.hidden)}>{service.hidden ? trans('Show in lists again') : trans('Hide from lists')}</DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </span>
                ) : null}
            </DashTd>
            <DashTd height={51.5}>
                <span className={cn('size-1.5 shrink-0 rounded-full', status.dot)} />
                <span className={cn('tracking-[-0.005em]', status.tone)}>
                    {status.label}
                    {status.extra ? <span className="text-fg-muted">{' ' + status.extra}</span> : null}
                </span>
            </DashTd>
            <DashTd height={51.5}>
                <span className={cn('truncate tracking-[-0.005em]', offline && 'text-fg-muted')}>{service.machine.name}</span>
            </DashTd>
            <DashTd height={51.5}>
                {cpu !== null ? (
                    <UsageMeter percent={cpu} className="gap-2!">
                        <span className="text-fg-primary">{cpu}%</span>
                    </UsageMeter>
                ) : (
                    <span className="text-fg-faint">–</span>
                )}
            </DashTd>
            <DashTd height={51.5}>
                {memory ? (
                    <UsageMeter percent={memory.percent} className="gap-2!">
                        <span className="text-fg-primary">{bytesLabel(memory.used)}</span>
                    </UsageMeter>
                ) : (
                    <span className="text-fg-faint">–</span>
                )}
            </DashTd>
            <DashTd height={51.5}>
                {ports.shown ? (
                    <span className="truncate font-ui-mono text-[12px]/4 text-fg-secondary" title={service.ports.join(', ')}>
                        {ports.shown}
                        {ports.more ? ' +' + ports.more : null}
                    </span>
                ) : (
                    <span className="text-fg-faint">–</span>
                )}
            </DashTd>
            <DashTd height={51.5} className="border-r-0!">
                <span className="ml-auto flex items-center">
                    {!managed && canManage && !offline ? (
                        <DashButton
                            size="sm"
                            label={trans('Adopt')}
                            loading={adopting}
                            onClick={(event) => {
                                event.stopPropagation();
                                onAdopt?.();
                            }}
                        />
                    ) : (
                        <FilledIcon name="chevron-right" className="text-fg-tertiary opacity-0 group-hover/row:opacity-100" />
                    )}
                </span>
            </DashTd>
        </DashTr>
    );
}
