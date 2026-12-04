'use client';

/* eslint-disable @next/next/no-img-element -- a workspace's own logo, as in the Vue component */
/** resources/js/components/workspace/WorkspaceMenu.vue */
import { Check, ChevronsUpDown, PinOff, Plus } from 'lucide-react';
import { useState } from 'react';
import type { MouseEvent } from 'react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import CreateWorkspaceDialog from '@/ui/components/workspace/CreateWorkspaceDialog';
import { usePinnedWorkspaces } from '@/ui/composables/usePinnedWorkspaces';
import { useWorkspaceSwitch } from '@/ui/composables/useWorkspaceSwitch';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { SolarLayoutGrid as LayoutGrid, SolarPin as Pin } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import { workspaceAddress } from '@/ui/lib/workspaceRoute';
import { workspaceInitial, workspaceTileColor } from '@/ui/lib/workspaceTile';
import { index as workspacesIndex } from '@/ui/routes/workspaces';
import type { SharedProps, Workspace, WorkspaceSummary } from '@/ui/types';

const row = 'flex h-8 cursor-pointer items-center gap-2.5 rounded-[7px] px-2 text-[14px]/5 text-(--ds-text-secondary) data-highlighted:text-(--ds-text)';
const icon = 'size-4 shrink-0 text-(--ds-text-muted)';

export default function WorkspaceMenu({ variant = 'inline', className }: { variant?: 'inline' | 'block' | 'crumb'; className?: string }) {
    const page = usePage<SharedProps & { workspace: Workspace }>();

    const current = page.props.workspace;
    const { isPinned, toggle: togglePin } = usePinnedWorkspaces();

    const all = page.props.workspaces;
    const pinnedList = all.filter(isPinned).sort((a, b) => (a.pinnedAt ?? '￿').localeCompare(b.pinnedAt ?? '￿'));
    const workspaces = [...pinnedList, ...all.filter((w) => !isPinned(w))];
    const lastPinned = workspaces.filter(isPinned).length - 1;

    const domain = new URL(page.props.dashboardUrl).host;

    const allWorkspacesUrl = new URL(workspacesIndex.url(), page.props.appUrl).href;

    const [creating, setCreating] = useState(false);
    // Controlled so a workspace row can close the menu while it keeps its link from opening.
    const [menuOpen, setMenuOpen] = useState(false);

    const { switchingTo, switchTo } = useWorkspaceSwitch();
    const shown: WorkspaceSummary | Workspace = switchingTo ?? current;

    const subline = (() => {
        const billing = current.billing;

        if (billing.onTrial && billing.trialDaysLeft !== null) {
            return trans(':count days left in your trial', {
                count: String(billing.trialDaysLeft),
            });
        }

        return [billing.planLabel, trans(billing.machineCount === 1 ? ':count machine' : ':count machines', { count: String(billing.machineCount) })].filter(Boolean).join(' · ');
    })();

    function onSelect(workspace: WorkspaceSummary): void {
        if (workspace.id !== current.id) {
            switchTo(workspace);
        }
    }

    const tile = (workspace: { logoUrl: string | null; name: string }) => (workspace.logoUrl ? <img src={workspace.logoUrl} alt="" className="size-full object-cover" /> : workspaceInitial(workspace.name));

    const label = trans('Switch workspace (current: :name)', {
        name: String(shown.name),
    });

    return (
        <div className={cn('min-w-0', className)}>
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                {variant === 'crumb' ? (
                    <DropdownMenuTrigger asChild>
                        <button
                            type="button"
                            className="group flex h-7 max-w-full min-w-0 cursor-pointer items-center gap-2 rounded-[6px] text-left font-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)"
                            aria-label={label}
                        >
                            <span className="dash-tile size-5 text-[11px]/3.5 font-medium" aria-hidden="true">
                                {tile(shown)}
                            </span>
                            <span className="truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-secondary transition-colors group-hover:text-fg-primary group-data-[state=open]:text-fg-primary">
                                {switchingTo ? trans('Switching…') : shown.name}
                            </span>
                        </button>
                    </DropdownMenuTrigger>
                ) : variant === 'block' ? (
                    <DropdownMenuTrigger asChild>
                        <button
                            type="button"
                            className="group flex h-10 w-full min-w-0 cursor-pointer items-center gap-2 rounded-[12px] p-1 text-left transition-colors duration-150 hover:bg-(--ds-hover) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring) data-[state=open]:bg-(--ds-hover)"
                            aria-label={label}
                        >
                            <span className={cn('flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-[10px] text-[13px]/4 font-semibold', workspaceTileColor(shown.id))} aria-hidden="true">
                                {tile(shown)}
                            </span>
                            <span className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate text-[14px]/4.5 text-(--ds-text)">{switchingTo ? trans('Switching…') : shown.name}</span>
                                <span className="truncate text-[11.5px]/4 text-(--ds-text-muted)">{subline}</span>
                            </span>
                            <ChevronsUpDown className="mr-1 size-3.5 shrink-0 text-(--ds-text-faint) transition-colors group-hover:text-(--ds-text-muted)" strokeWidth={1.75} />
                        </button>
                    </DropdownMenuTrigger>
                ) : (
                    <DropdownMenuTrigger asChild>
                        <button
                            type="button"
                            className="group flex h-8 max-w-full min-w-0 cursor-pointer items-center gap-2 rounded-[8px] pr-1.5 pl-1.5 text-left transition-colors duration-150 hover:bg-(--ds-hover) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring) data-[state=open]:bg-(--ds-hover)"
                            aria-label={label}
                        >
                            <span className={cn('flex size-4.5 shrink-0 items-center justify-center overflow-hidden rounded-[5px] text-[10px]/3 font-semibold', workspaceTileColor(shown.id))} aria-hidden="true">
                                {tile(shown)}
                            </span>
                            <span className="truncate text-[14px]/5 font-medium tracking-[-0.01em] text-(--ds-text)">{switchingTo ? trans('Switching…') : shown.name}</span>
                            <ChevronsUpDown className="size-3.5 shrink-0 text-(--ds-text-faint) transition-colors group-hover:text-(--ds-text-muted)" strokeWidth={1.75} />
                        </button>
                    </DropdownMenuTrigger>
                )}

                <DropdownMenuContent className="ds-modal w-56 rounded-[12px] p-1.5 font-ui" side={variant === 'block' ? 'top' : 'bottom'} alignOffset={variant === 'crumb' ? -4 : 0} align="start" sideOffset={6}>
                    {workspaces.map((workspace, index) => (
                        <div key={workspace.id} className={cn('group/row relative', index === lastPinned && lastPinned < workspaces.length - 1 ? 'mb-1 border-b border-(--ds-divider) pb-1' : '')}>
                            <DropdownMenuItem asChild>
                                <a
                                    href={workspace.url}
                                    className={cn(row, 'pr-14', workspace.id === current.id ? 'text-(--ds-text)' : '')}
                                    aria-current={workspace.id === current.id ? 'page' : undefined}
                                    title={workspaceAddress(workspace.url)}
                                    onClick={(event: MouseEvent) => {
                                        // Vue's @click.prevent; the menu closes as a selected item would.
                                        event.preventDefault();
                                        setMenuOpen(false);
                                        onSelect(workspace);
                                    }}
                                >
                                    <span className={cn('flex size-4.5 shrink-0 items-center justify-center overflow-hidden rounded-[5px] text-[10px]/3 font-semibold', workspaceTileColor(workspace.id))} aria-hidden="true">
                                        {tile(workspace)}
                                    </span>
                                    <span className="truncate">{workspace.name}</span>
                                </a>
                            </DropdownMenuItem>
                            <div className="pointer-events-none absolute inset-y-0 right-2 flex items-center gap-1">
                                <button
                                    type="button"
                                    className="pointer-events-auto flex size-6 cursor-pointer items-center justify-center rounded-md text-(--ds-text-faint) opacity-0 group-hover/row:opacity-100 hover:bg-(--ds-active) hover:text-(--ds-text) focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                    aria-label={
                                        isPinned(workspace)
                                            ? trans('Unpin :name', {
                                                  name: String(workspace.name),
                                              })
                                            : trans('Pin :name to the top', {
                                                  name: String(workspace.name),
                                              })
                                    }
                                    aria-pressed={isPinned(workspace)}
                                    title={isPinned(workspace) ? trans('Unpin') : trans('Pin to the top')}
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        event.preventDefault();
                                        togglePin(workspace);
                                    }}
                                >
                                    {isPinned(workspace) ? <PinOff className="hidden size-3.5 group-hover/row:block" strokeWidth={1.75} /> : null}
                                    <Pin className={cn('size-3.5', isPinned(workspace) && 'fill-current group-hover/row:hidden')} strokeWidth={1.75} />
                                </button>
                                {workspace.id === current.id ? <Check className="size-3.5 shrink-0 text-(--ds-text)" strokeWidth={2} /> : <span className="size-3.5 shrink-0" />}
                            </div>
                        </div>
                    ))}

                    <DropdownMenuItem asChild className={cn(row, 'text-(--ds-text-muted)')}>
                        <a href={allWorkspacesUrl}>
                            <LayoutGrid className={icon} strokeWidth={1.6} />
                            {trans('All workspaces')}
                        </a>
                    </DropdownMenuItem>
                    <DropdownMenuItem className={cn(row, 'text-(--ds-text-muted)')} onSelect={() => setCreating(true)}>
                        <Plus className={icon} strokeWidth={1.6} />
                        {trans('Create workspace')}
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>

            <CreateWorkspaceDialog open={creating} onOpenChange={setCreating} domain={domain} />
        </div>
    );
}
