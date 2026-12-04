/** resources/js/components/machines/MachineRow.vue */
import { Ellipsis, ExternalLink } from 'lucide-react';
import { useState } from 'react';
import CpuBar from '@/ui/components/machines/CpuBar';
import EnvironmentBadge from '@/ui/components/machines/EnvironmentBadge';
import InstallingBadge from '@/ui/components/machines/InstallingBadge';
import type { Machine, MachineColumns } from '@/ui/components/machines/machines';
import ProviderName from '@/ui/components/machines/ProviderName';
import SetupBadge from '@/ui/components/machines/SetupBadge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { SolarCopy as Copy, SolarScanSearch as ScanSearch, SolarSquareTerminal as SquareTerminal, SolarTrash2 as Trash2, SolarWrench as Wrench } from '@/ui/lib/solarIcons';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';

type Props = {
    machine: Machine;
    columns: MachineColumns;
    interactive?: boolean;
    selected?: boolean;
    dashboard?: boolean;
    deletable?: boolean;
    nested?: boolean;
    onToggle?: () => void;
    onView?: () => void;
    onDetails?: () => void;
    onDelete?: () => void;
};

export default function MachineRow({
    machine,
    columns,
    interactive = false,
    selected = false,
    dashboard = false,
    deletable = false,
    nested = false,
    onToggle,
    onView,
    onDetails,
    onDelete,
}: Props) {
    const page = usePage<{ workspace: { slug: string } }>();

    function openConsole(): void {
        if (!machine.id) return;
        router.visit(`${onWorkspace(machinesRoutes.show({ workspace: page.props.workspace.slug, machine: machine.id })).url}?console`);
    }

    async function copyIp(): Promise<void> {
        try {
            await navigator.clipboard.writeText(machine.ip);
            toast.success(trans('IP address copied'));
        } catch {
            toast.error(trans('Couldn’t copy the IP address'));
        }
    }

    const focusRing = `focus-visible:outline-2 focus-visible:outline-offset-2 ${dashboard ? 'focus-visible:outline-(--ds-ring)' : 'focus-visible:outline-[#60A5FA]'}`;

    const tone = dashboard
        ? {
              row: 'text-(--ds-text-strong) border-(--ds-divider)',
              selected: 'bg-(--ds-subtle)',
              checked: 'bg-(--ds-inverse)',
              checkmark: 'stroke-(--ds-inverse-text)',
              unchecked: 'border-(--ds-border-hover) hover:border-(--ds-border-focus)',
              box: 'border-(--ds-border-hover)',
              name: 'text-(--ds-text)',
              meta: 'text-(--ds-text-faint)',
              backup: 'bg-(--ds-green)',
              actions: 'text-(--ds-text-muted)',
              actionHover: 'hover:bg-(--ds-hover) hover:text-(--ds-text)',
          }
        : {
              row: 'text-[#D6D5D0] border-[#222221]',
              selected: 'bg-[#1A1A19]',
              checked: 'bg-[#EEEEEC]',
              checkmark: 'stroke-[#111110]',
              unchecked: 'border-[#3B3A37] hover:border-[#5A5955]',
              box: 'border-[#3B3A37]',
              name: 'text-[#EEEEEC]',
              meta: 'text-[#7C7B76]',
              backup: 'bg-[#4ADE80]',
              actions: 'text-[#8F8E89]',
              actionHover: 'hover:bg-[#222221] hover:text-[#EEEEEC]',
          };

    // Vue: ref(!!machine.setup) plus a watch that turns it back on when a stage comes in.
    const [settingUp, setSettingUp] = useState(!!machine.setup);
    const [seenSetup, setSeenSetup] = useState(machine.setup);
    if (machine.setup !== seenSetup) {
        setSeenSetup(machine.setup);
        if (machine.setup) setSettingUp(true);
    }

    const clickable = interactive && !!machine.id;

    return (
        <div
            className={cn(
                'flex h-13 items-center border-b pr-4 font-ui text-[13px]/4 last:border-b-0',
                nested ? 'pl-10' : 'pl-4',
                tone.row,
                selected
                    ? tone.selected
                    : cn(clickable && 'cursor-pointer transition-colors', dashboard && clickable && 'hover:bg-(--ds-row-hover)', !dashboard && clickable && 'hover:bg-[#161615]'),
            )}
            role="row"
            tabIndex={clickable ? 0 : undefined}
            aria-selected={interactive ? selected : undefined}
            onClick={() => {
                if (clickable) onView?.();
            }}
            onKeyDown={(event) => {
                if (event.key === 'Enter' && event.target === event.currentTarget && clickable) onView?.();
            }}
        >
            <div className={cn(columns.machine, 'flex items-center gap-2.5')} role="cell">
                {interactive ? (
                    <button
                        type="button"
                        role="checkbox"
                        aria-checked={selected}
                        aria-label={trans('Select :name', { name: String(machine.name) })}
                        className={cn('flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm', selected ? tone.checked : cn('border-[1.5px]', tone.unchecked), focusRing)}
                        onClick={(event) => {
                            event.stopPropagation();
                            onToggle?.();
                        }}
                    >
                        {selected ? (
                            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                                <path
                                    pathLength="1"
                                    d="M2 5.2L4.2 7.2L8 3"
                                    fill="none"
                                    className={cn(tone.checkmark, dashboard && 'mi-draw')}
                                    strokeWidth="1.6"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                />
                            </svg>
                        ) : null}
                    </button>
                ) : (
                    <span className={cn('size-4 shrink-0 rounded-sm border-[1.5px]', tone.box)} />
                )}
                {machine.iconUrl ? <img src={machine.iconUrl} alt="" className="size-7 shrink-0 rounded-md border border-(--ds-border) object-cover" /> : null}
                <div className="flex min-w-0 flex-col gap-0.5">
                    {machine.uid ? (
                        <button
                            type="button"
                            className={cn('text-left text-[13.5px]/4 font-medium hover:underline', tone.name)}
                            onClick={(event) => {
                                event.stopPropagation();
                                onView?.();
                            }}
                        >
                            {machine.name}
                            {machine.maintenance ? <Wrench className="ml-1 inline size-3 text-(--ds-amber)" strokeWidth={2} aria-label={trans('In maintenance')} /> : null}
                        </button>
                    ) : (
                        <span className={cn('text-[13.5px]/4 font-medium', tone.name)}>{machine.name}</span>
                    )}
                    <span className={cn('font-ui-mono text-[11px]/4', tone.meta)}>
                        {machine.connection === 'connecting'
                            ? trans('Connecting daemon…')
                            : machine.connection === 'offline'
                              ? trans('Daemon offline')
                              : machine.connection === 'degraded'
                                ? trans('Daemon delayed')
                                : machine.ip}
                    </span>
                </div>
            </div>

            <div className={cn(columns.environment, 'flex items-center')} role="cell">
                {settingUp ? (
                    <SetupBadge stage={machine.setup ?? null} findings={machine.setupFindings} onFinished={() => setSettingUp(false)} />
                ) : machine.installing ? (
                    <InstallingBadge cycle={!dashboard} themed={dashboard} />
                ) : (
                    <EnvironmentBadge environment={machine.environment} themed={dashboard} />
                )}
            </div>

            <div className={columns.provider} role="cell">
                <ProviderName name={machine.provider} />
            </div>
            <div className={columns.services} role="cell">
                {machine.services}
            </div>
            <div className={columns.memory} role="cell">
                {machine.memory}
            </div>

            <div className={cn(columns.cpu, 'flex items-center')} role="cell">
                {machine.cpu !== null ? <CpuBar cpu={machine.cpu} themed={dashboard} /> : <span className="text-(--ds-text-faint)">–</span>}
            </div>

            <div className={cn(columns.lastBackup, 'flex items-center gap-1.75')} role="cell">
                <span className={cn('size-1.5 shrink-0 rounded-full', tone.backup)} />
                {machine.lastBackup}
            </div>

            <div className={cn('flex justify-end', columns.actions, tone.actions)} role="cell">
                {interactive && dashboard ? (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <button
                                type="button"
                                className={cn('-mr-1.5 flex size-7 cursor-pointer items-center justify-center rounded-md data-[state=open]:bg-(--ds-hover) data-[state=open]:text-(--ds-text)', tone.actionHover, focusRing)}
                                aria-label={trans('Actions for :name', { name: String(machine.name) })}
                                onClick={(event) => event.stopPropagation()}
                                onKeyDown={(event) => {
                                    if (event.key === 'Enter') event.stopPropagation();
                                }}
                            >
                                <Ellipsis className="size-4" />
                            </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent className="ds-modal min-w-48 font-ui" align="end" onClick={(event) => event.stopPropagation()}>
                            <DropdownMenuItem disabled={!machine.id} onSelect={() => onView?.()}>
                                <ExternalLink className="size-4" strokeWidth={1.75} />
                                {trans('Open machine') + ' '}
                            </DropdownMenuItem>
                            <DropdownMenuItem disabled={!machine.id} onSelect={() => onDetails?.()}>
                                <ScanSearch className="size-4" strokeWidth={1.75} />
                                {trans('Discovery details') + ' '}
                            </DropdownMenuItem>
                            <DropdownMenuItem disabled={!machine.id} onSelect={openConsole}>
                                <SquareTerminal className="size-4" strokeWidth={1.75} />
                                {trans('Console')}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => void copyIp()}>
                                <Copy className="mi-copy size-4" strokeWidth={1.75} />
                                {trans('Copy IP address') + ' '}
                            </DropdownMenuItem>
                            {deletable && machine.id ? (
                                <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem className="text-(--ds-red) focus:bg-(--ds-red)/10 focus:text-(--ds-red)" onSelect={() => onDelete?.()}>
                                        <Trash2 className="size-4 text-current" strokeWidth={1.75} />
                                        {trans('Delete machine') + ' '}
                                    </DropdownMenuItem>
                                </>
                            ) : null}
                        </DropdownMenuContent>
                    </DropdownMenu>
                ) : interactive ? (
                    <button
                        type="button"
                        className={cn('-mr-1.5 flex size-7 cursor-pointer items-center justify-center rounded-md', tone.actionHover, focusRing)}
                        aria-label={trans('Actions for :name', { name: String(machine.name) })}
                        onClick={(event) => {
                            event.stopPropagation();
                            onView?.();
                        }}
                    >
                        <Ellipsis className="size-4" />
                    </button>
                ) : (
                    <Ellipsis className="size-4" />
                )}
            </div>
        </div>
    );
}
