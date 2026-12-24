/** resources/js/components/backups/BackupMachinesTable.vue */
import { Check, ChevronDown, ChevronRight, ChevronsUpDown, CircleCheck, CircleMinus, CircleX, Ellipsis, LoaderCircle } from 'lucide-react';
import { Fragment, useState } from 'react';
import type { ComponentProps, MouseEvent } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import LogoStack from '@/ui/components/dash/LogoStack';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import TintBadge from '@/ui/components/summary/TintBadge';
import type { TintTone } from '@/ui/components/summary/TintBadge';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from '@/ui/components/ui/dropdown-menu';
import { brandMark } from '@/ui/lib/brandLogos';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';
import { destinationKind, serviceKind, serviceLogo, size, startedAgo, when } from './backups';
import type { BackupMachine, BackupService, BackupState, Destination, Schedule } from './backups';

type Badge = { tone: TintTone; icon: ComponentProps<typeof TintBadge>['icon']; label: string; spin?: boolean };

function badges(): Record<BackupState | 'never', Badge> {
    return {
        succeeded: { tone: 'green', icon: CircleCheck, label: trans('Done') },
        failed: { tone: 'red', icon: CircleX, label: trans('Failed') },
        running: { tone: 'blue', icon: LoaderCircle, label: trans('Running'), spin: true },
        queued: { tone: 'blue', icon: LoaderCircle, label: trans('Queued'), spin: true },
        skipped: { tone: 'grey', icon: CircleMinus, label: trans('Nothing to keep') },
        never: { tone: 'grey', icon: CircleMinus, label: trans('Never') },
    };
}

function destinationLogo(destination: Destination): string | null {
    return destinationKind(destination).logo;
}

function serviceNames(machine: BackupMachine): string[] {
    return machine.serviceList.map(serviceLogo);
}

function servicesLabel(count: number): string {
    return count === 1 ? trans('1 service') : trans(':count services', { count: String(count) });
}

function serviceTitle(service: BackupService): string {
    return brandMark(serviceLogo(service))?.title ?? serviceKind(service.kind);
}

const machineHref = (id: number) => workspacePath(`/machines/${id}`);

const keepChoices = [3, 7, 14, 30, 60, 90];

// The machine's own number is added on purpose: one set through the API or
// MCP may not be a preset, and it still needs its check mark.
function keepOptions(machine: BackupMachine): number[] {
    return [...new Set([...keepChoices, machine.keep])].sort((a, b) => a - b);
}

function keepLabel(count: number): string {
    return trans('The last :count', { count: String(count) });
}

const stop = (event: MouseEvent) => event.stopPropagation();

export default function BackupMachinesTable({
    machines,
    destinations,
    canManage,
    saving,
    running,
    keepReleased,
    selected,
    onSelectedChange,
    onSave,
    onRun,
    onRestore,
    onAddDestination,
}: {
    machines: BackupMachine[];
    destinations: Destination[];
    canManage: boolean;
    saving: number | null;
    running: number[];
    // Whether any daemon release can keep a number other than 7.
    keepReleased: boolean;
    selected: number[];
    onSelectedChange?: (value: number[]) => void;
    onSave?: (machine: BackupMachine, change: { destinationId?: number | null; schedule?: Schedule; keep?: number }) => void;
    onRun?: (machine: BackupMachine) => void;
    onRestore?: (machine: BackupMachine, service: BackupService) => void;
    onAddDestination?: () => void;
}) {
    // Dates are in the viewer's time zone, which only the browser knows.
    const mounted = useMounted();
    const [expanded, setExpanded] = useState<number[]>([]);

    function toggle(id: number): void {
        setExpanded((list) => (list.includes(id) ? list.filter((n) => n !== id) : [...list, id]));
    }

    function pick(id: number, on: boolean): void {
        onSelectedChange?.(on ? [...new Set([...selected, id])] : selected.filter((n) => n !== id));
    }

    const allPicked = machines.length > 0 && machines.every((m) => selected.includes(m.id));
    const somePicked = !allPicked && machines.some((m) => selected.includes(m.id));

    const byId = new Map(destinations.map((d) => [d.id, d] as const));

    function destinationOf(machine: BackupMachine): Destination | null {
        return machine.destinationId === null ? null : (byId.get(machine.destinationId) ?? null);
    }

    const schedules: { value: Schedule; label: string }[] = [
        { value: 'daily', label: trans('Daily') },
        { value: 'weekly', label: trans('Weekly') },
        { value: 'off', label: trans('Off') },
    ];

    function scheduleLabel(schedule: Schedule): string {
        return schedules.find((s) => s.value === schedule)?.label ?? '';
    }

    const badgeOf = badges();

    function machineBadge(machine: BackupMachine): Badge {
        return badgeOf[machine.lastRun?.state ?? 'never'];
    }

    return (
        <DashTable
            head={
                <>
                    <DashTh
                        icon="machines-fill"
                        width={250}
                        first
                        lead={
                            canManage ? (
                                <DashCheckbox
                                    value={allPicked}
                                    indeterminate={somePicked}
                                    label={trans('Select all machines')}
                                    onValueChange={(on) => onSelectedChange?.(on ? machines.map((m) => m.id) : [])}
                                />
                            ) : undefined
                        }
                    >
                        {trans('Machine')}
                    </DashTh>
                    <DashTh icon="database-fill" width={196}>
                        {trans('Destination')}
                    </DashTh>
                    <DashTh icon="activity-fill" width={116}>
                        {trans('Schedule')}
                    </DashTh>
                    <DashTh icon="layers-fill" width={140}>
                        {trans('Services')}
                    </DashTh>
                    <DashTh icon="setup-fill" width={200}>
                        {trans('Last backup')}
                    </DashTh>
                    <DashTh icon="zip-fill" width={90} className="border-r-0!">
                        {trans('Size')}
                    </DashTh>
                    <DashTh fill className="border-r-0!" />
                </>
            }
        >
            {machines.map((machine) => {
                const destination = destinationOf(machine);
                const badge = machineBadge(machine);
                const open = expanded.includes(machine.id);
                const Chevron = open ? ChevronDown : ChevronRight;

                return (
                    <Fragment key={machine.id}>
                        <DashTr
                            clickable
                            className={cn(selected.includes(machine.id) && 'bg-[rgb(59_156_255/0.06)]')}
                            aria-selected={selected.includes(machine.id) || undefined}
                            aria-expanded={open}
                            onClick={() => toggle(machine.id)}
                        >
                            <DashTd
                                first
                                className="[&>div]:max-w-[250px]"
                                lead={
                                    canManage ? (
                                        <DashCheckbox value={selected.includes(machine.id)} label={trans('Select :name', { name: machine.name })} onValueChange={(on) => pick(machine.id, on)} />
                                    ) : undefined
                                }
                            >
                                <span className="flex min-w-0 items-center gap-2">
                                    <BrandLogo name={machine.provider} />
                                    <Link
                                        href={workspacePath(`/machines/${machine.id}/backups`)}
                                        className="max-w-[110px] shrink-0 truncate font-medium tracking-[-0.01em] text-fg-primary hover:underline hover:underline-offset-4"
                                        onClick={stop}
                                    >
                                        {machine.name}
                                    </Link>
                                    <span className="truncate font-ui-mono text-[11.5px]/4 text-fg-faint">{machine.ip}</span>
                                </span>
                                <Chevron className="ml-auto size-3.5 shrink-0 text-fg-muted" strokeWidth={2} aria-hidden="true" />
                            </DashTd>

                            <DashTd className="[&>div]:max-w-[196px]">
                                {canManage ? (
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <button
                                                type="button"
                                                className="-ml-1 flex h-7 max-w-full min-w-0 cursor-pointer items-center gap-2 rounded-[6px] px-1 hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-(--ds-ring) data-[state=open]:bg-surface-raised"
                                                aria-label={trans('Where :name’s backups go', { name: machine.name })}
                                                disabled={saving === machine.id}
                                                onClick={stop}
                                            >
                                                {destination ? (
                                                    <>
                                                        {destinationLogo(destination) ? (
                                                            <BrandLogo name={destinationLogo(destination)} />
                                                        ) : (
                                                            <FilledIcon name="database-fill" className="text-fg-muted" />
                                                        )}
                                                        <span className="truncate font-medium tracking-[-0.01em] text-fg-secondary">{destination.name}</span>
                                                    </>
                                                ) : (
                                                    <span className="text-fg-faint">{trans('Not set')}</span>
                                                )}
                                            </button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="start" className="min-w-56 font-ui" onClick={stop}>
                                            <DropdownMenuLabel className="text-[12px] font-medium text-fg-muted">{trans('Send backups to')}</DropdownMenuLabel>
                                            {destinations.map((option) => (
                                                <DropdownMenuItem key={option.id} disabled={option.machineId === machine.id} onSelect={() => onSave?.(machine, { destinationId: option.id })}>
                                                    {destinationLogo(option) ? (
                                                        <BrandLogo name={destinationLogo(option)} size={14} />
                                                    ) : (
                                                        <FilledIcon name="database-fill" size={14} className="text-fg-muted" />
                                                    )}
                                                    <span className="flex-1 truncate">{option.machineId === machine.id ? trans(':name (on this machine)', { name: option.name }) : option.name}</span>
                                                    {machine.destinationId === option.id ? <Check className="size-4" /> : null}
                                                </DropdownMenuItem>
                                            ))}
                                            {destinations.length ? <DropdownMenuSeparator /> : null}
                                            <DropdownMenuItem onSelect={() => onSave?.(machine, { destinationId: null })}>
                                                <span className="flex-1">{trans('Not backed up')}</span>
                                                {machine.destinationId === null ? <Check className="size-4" /> : null}
                                            </DropdownMenuItem>
                                            <DropdownMenuItem onSelect={() => onAddDestination?.()}>{trans('Add a destination…')}</DropdownMenuItem>
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                ) : destination ? (
                                    <>
                                        {destinationLogo(destination) ? <BrandLogo name={destinationLogo(destination)} /> : null}
                                        <span className="truncate font-medium text-fg-secondary">{destination.name}</span>
                                    </>
                                ) : (
                                    <span className="text-fg-faint">{trans('Not set')}</span>
                                )}
                            </DashTd>

                            <DashTd>
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <button
                                            type="button"
                                            className={cn(
                                                'flex h-[26px] cursor-pointer items-center gap-1.5 rounded-[6px] border-[0.5px] border-edge-control bg-surface-badge pr-1.5 pl-[9px] text-[12.5px]/4 font-medium tracking-[-0.005em] shadow-[0_1px_1.5px_rgb(0_0_0/0.45),inset_0_1px_0_rgb(255_255_255/0.04)] focus-visible:outline-2 focus-visible:outline-(--ds-ring) disabled:cursor-not-allowed dark:border-[#303030] dark:bg-[#1f1f1f]',
                                                machine.schedule === 'off' ? 'text-fg-tertiary' : 'text-fg-primary',
                                            )}
                                            disabled={!canManage || !machine.destinationId || saving === machine.id}
                                            title={machine.destinationId ? undefined : trans('Choose where its backups go first.')}
                                            aria-label={trans('How often :name is backed up', { name: machine.name })}
                                            onClick={stop}
                                        >
                                            {scheduleLabel(machine.schedule)}
                                            <ChevronsUpDown className="size-[13px] text-fg-muted" strokeWidth={2} aria-hidden="true" />
                                        </button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="start" className="min-w-36 font-ui" onClick={stop}>
                                        {schedules.map((option) => (
                                            <DropdownMenuItem key={option.value} onSelect={() => onSave?.(machine, { schedule: option.value })}>
                                                <span className="flex-1">{option.label}</span>
                                                {machine.schedule === option.value ? <Check className="size-4" /> : null}
                                            </DropdownMenuItem>
                                        ))}
                                        {keepReleased ? (
                                            <>
                                                <DropdownMenuSeparator />
                                                <DropdownMenuLabel>{trans('Kept on the machine')}</DropdownMenuLabel>
                                                {machine.canChooseKeep ? (
                                                    <>
                                                        <p className="max-w-52 px-2 pb-1 text-[12px]/4 text-fg-tertiary">
                                                            {trans(
                                                                'A lower number removes the oldest at the next backup or restore. A restore that works uses one too, for the snapshot taken before it.',
                                                            )}
                                                        </p>
                                                        {machine.cannotKeepFewer ? <p className="max-w-52 px-2 pb-1 text-[12px]/4 text-fg-tertiary">{machine.cannotKeepFewer}</p> : null}
                                                        {keepOptions(machine).map((count) => (
                                                            <DropdownMenuItem
                                                                key={count}
                                                                disabled={count < machine.keep && machine.cannotKeepFewer !== null}
                                                                onSelect={() => onSave?.(machine, { keep: count })}
                                                            >
                                                                <span className="flex-1">{keepLabel(count)}</span>
                                                                {machine.keep === count ? <Check className="size-4" /> : null}
                                                            </DropdownMenuItem>
                                                        ))}
                                                    </>
                                                ) : (
                                                    <DropdownMenuItem disabled>
                                                        <span className="flex-1">{keepLabel(machine.keep)}</span>
                                                        <span className="text-fg-faint">{trans('Update the daemon to change')}</span>
                                                    </DropdownMenuItem>
                                                )}
                                            </>
                                        ) : null}
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            </DashTd>

                            <DashTd className="[&>div]:max-w-[140px]">
                                <LogoStack names={serviceNames(machine)} titles={machine.serviceList.map((service) => service.name)} max={2} />
                                <span
                                    className={cn('font-medium tracking-[-0.01em]', !machine.services && 'text-fg-faint')}
                                    title={machine.services ? undefined : trans('Only services ServerOS manages are backed up. Deploy or adopt one first.')}
                                >
                                    {servicesLabel(machine.services)}
                                </span>
                            </DashTd>

                            <DashTd className="[&>div]:max-w-[200px]">
                                <TintBadge tone={badge.tone} icon={badge.icon} spin={badge.spin} label={badge.label} />
                                {machine.lastRun ? (
                                    <span
                                        className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-tertiary"
                                        title={machine.lastRun.error ?? (machine.lastRun.at && mounted ? new Date(machine.lastRun.at).toLocaleString() : undefined)}
                                    >
                                        {mounted ? (machine.lastRun.state === 'running' ? startedAgo(machine.lastRun.at) : when(machine.lastRun.at)) : ''}
                                    </span>
                                ) : null}
                            </DashTd>

                            <DashTd className="border-r-0! [&>div]:max-w-[90px]">
                                {machine.lastRun?.bytes ? (
                                    <span className="font-ui-mono text-[12px]/4 text-fg-secondary">{size(machine.lastRun.bytes)}</span>
                                ) : (
                                    <span className="font-medium text-fg-faint">–</span>
                                )}
                            </DashTd>

                            <DashTd className="border-r-0! [&>div]:relative [&>div]:justify-end [&>div]:gap-2.5">
                                {canManage ? (
                                    <>
                                        {machine.lastRun?.state === 'failed' ? (
                                            <DashButton
                                                size="sm"
                                                label={trans('Retry')}
                                                loading={running.includes(machine.id)}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    onRun?.(machine);
                                                }}
                                            />
                                        ) : machine.destinationId && machine.lastRun?.state !== 'running' ? (
                                            <span
                                                className={cn(
                                                    'absolute inset-y-0 right-[46px] flex items-center transition-opacity duration-100 group-hover/row:pointer-events-auto group-hover/row:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100',
                                                    running.includes(machine.id) ? 'opacity-100' : 'pointer-events-none opacity-0',
                                                )}
                                            >
                                                <DashButton
                                                    size="sm"
                                                    label={trans('Back up now')}
                                                    loading={running.includes(machine.id)}
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        onRun?.(machine);
                                                    }}
                                                />
                                            </span>
                                        ) : null}
                                        <DropdownMenu>
                                            <DropdownMenuTrigger asChild>
                                                <button
                                                    type="button"
                                                    className="flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-fg-muted hover:bg-surface-raised hover:text-fg-secondary focus-visible:outline-2 focus-visible:outline-(--ds-ring) data-[state=open]:bg-surface-raised"
                                                    aria-label={trans('Actions for :name', { name: machine.name })}
                                                    onClick={stop}
                                                >
                                                    <Ellipsis className="size-4" strokeWidth={2} />
                                                </button>
                                            </DropdownMenuTrigger>
                                            <DropdownMenuContent align="end" className="min-w-48 font-ui" onClick={stop}>
                                                <DropdownMenuItem disabled={!machine.destinationId} onSelect={() => onRun?.(machine)}>
                                                    {trans('Back up now')}
                                                </DropdownMenuItem>
                                                <DropdownMenuItem onSelect={() => toggle(machine.id)}>{open ? trans('Hide services') : trans('Show services and restore')}</DropdownMenuItem>
                                                <DropdownMenuSub>
                                                    <DropdownMenuSubTrigger>{trans('Destination')}</DropdownMenuSubTrigger>
                                                    <DropdownMenuSubContent className="font-ui">
                                                        {destinations.map((option) => (
                                                            <DropdownMenuItem
                                                                key={option.id}
                                                                disabled={option.machineId === machine.id}
                                                                onSelect={() => onSave?.(machine, { destinationId: option.id })}
                                                            >
                                                                <span className="flex-1">{option.name}</span>
                                                                {machine.destinationId === option.id ? <Check className="size-4" /> : null}
                                                            </DropdownMenuItem>
                                                        ))}
                                                        <DropdownMenuItem onSelect={() => onSave?.(machine, { destinationId: null })}>{trans('Not backed up')}</DropdownMenuItem>
                                                    </DropdownMenuSubContent>
                                                </DropdownMenuSub>
                                                <DropdownMenuSeparator />
                                                <DropdownMenuItem asChild>
                                                    <Link href={machineHref(machine.id)}>{trans('Open machine')}</Link>
                                                </DropdownMenuItem>
                                            </DropdownMenuContent>
                                        </DropdownMenu>
                                    </>
                                ) : null}
                            </DashTd>
                        </DashTr>

                        {open ? (
                            <>
                                {machine.serviceList.map((service) => {
                                    const last = service.last;
                                    const lastBadge = last ? badgeOf[last.state] : badgeOf.never;

                                    return (
                                        <tr key={`${machine.id}-${service.key}`} className="bg-surface-card-footer">
                                            <DashTd height={36} className="[&>div]:max-w-[250px] [&>div]:pl-[47px]!">
                                                <span className="flex min-w-0 items-center gap-3">
                                                    <BrandLogo name={serviceLogo(service)} src={service.iconUrl} size={14} />
                                                    <span className="max-w-[120px] shrink-0 truncate font-medium tracking-[-0.01em] text-fg-secondary" title={service.name}>
                                                        {service.name}
                                                    </span>
                                                    <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">{serviceTitle(service)}</span>
                                                </span>
                                            </DashTd>
                                            <DashTd height={36} />
                                            <DashTd height={36} />
                                            <DashTd height={36} />
                                            <DashTd height={36}>
                                                {last ? (
                                                    <>
                                                        <TintBadge tone={lastBadge.tone} icon={lastBadge.icon} spin={lastBadge.spin} label={lastBadge.label} />
                                                        <span className="truncate text-[12px]/4 text-fg-tertiary" title={last.error ?? undefined}>
                                                            {mounted ? (last.state === 'running' || last.state === 'queued' ? startedAgo(last.createdAt) : when(last.createdAt)) : ''}
                                                        </span>
                                                    </>
                                                ) : (
                                                    <TintBadge tone={lastBadge.tone} icon={lastBadge.icon} label={lastBadge.label} />
                                                )}
                                            </DashTd>
                                            <DashTd height={36} className="border-r-0!">
                                                {last?.bytes ? <span className="font-ui-mono text-[12px]/4 text-fg-secondary">{size(last.bytes)}</span> : <span className="font-medium text-fg-faint">–</span>}
                                            </DashTd>
                                            <DashTd height={36} className="border-r-0! [&>div]:justify-end">
                                                {canManage && last?.state === 'succeeded' ? (
                                                    <button
                                                        type="button"
                                                        className={cn(
                                                            'cursor-pointer rounded-[4px] text-[12.5px]/4 font-medium tracking-[-0.005em] focus-visible:outline-2 focus-visible:outline-(--ds-ring)',
                                                            last.cannotRestore ? 'text-fg-faint' : 'text-fg-secondary hover:text-fg-primary',
                                                        )}
                                                        title={last.cannotRestore ?? undefined}
                                                        onClick={() => onRestore?.(machine, service)}
                                                    >
                                                        {trans('Restore…')}
                                                    </button>
                                                ) : null}
                                            </DashTd>
                                        </tr>
                                    );
                                })}
                                {!machine.serviceList.length ? (
                                    <tr className="bg-surface-card-footer">
                                        <td colSpan={7} className="h-9 border-b-[0.5px] border-edge pl-[47px] text-[12px]/4 text-fg-tertiary">
                                            {trans('Only services ServerOS manages are backed up. Deploy or adopt one first.')}
                                        </td>
                                    </tr>
                                ) : null}
                            </>
                        ) : null}
                    </Fragment>
                );
            })}
        </DashTable>
    );
}
