'use client';

/** resources/js/components/workspace/shell/AppSidebar.vue */
import { X } from 'lucide-react';
import { Fragment, useState } from 'react';
import type { Ref } from 'react';
import serverosMark from '@/ui/components/dash/assets/serveros-mark.svg';
import SectionLabel from '@/ui/components/dash/SectionLabel';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import AccountMenu from '@/ui/components/workspace/AccountMenu';
import SidebarItem from '@/ui/components/workspace/shell/SidebarItem';
import SidebarNewDashboard from '@/ui/components/workspace/shell/SidebarNewDashboard';
import SidebarSubItem from '@/ui/components/workspace/shell/SidebarSubItem';
import { openGroupFor, useWorkspaceNav } from '@/ui/components/workspace/workspaceNav';
import type { WorkspaceNavGroupKey, WorkspaceNavItem } from '@/ui/components/workspace/workspaceNav';
import { useAssistant } from '@/ui/composables/useAssistant';
import { useCommandPalette } from '@/ui/composables/useCommandPalette';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import type { SharedProps } from '@/ui/types';

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)';

function isGroup(item: WorkspaceNavItem): item is WorkspaceNavItem & {
    key: WorkspaceNavGroupKey;
} {
    return item.key === 'machines' || item.key === 'developers';
}

export default function AppSidebar({
    collapsed = false,
    collapsible = false,
    closable = false,
    onToggle,
    onClose,
    className,
    ref,
}: {
    collapsed?: boolean;
    collapsible?: boolean;
    closable?: boolean;
    onToggle?: () => void;
    onClose?: () => void;
    className?: string;
    ref?: Ref<HTMLDivElement | null>;
}) {
    const page = usePage<SharedProps>();
    const items = useWorkspaceNav();
    const palette = useCommandPalette();
    const { open: assistantOpen, toggle: toggleAssistant } = useAssistant();

    const menu = items.filter((item) => item.section === 'menu');
    const other = items.filter((item) => item.section === 'other');

    // watch(page.component): the open group follows the page; a click may change it in between.
    const [openGroup, setOpenGroup] = useState<WorkspaceNavGroupKey | null>(() => openGroupFor(items));
    const [openFor, setOpenFor] = useState(page.component);
    if (openFor !== page.component) {
        setOpenFor(page.component);
        setOpenGroup(openGroupFor(items));
    }

    function groupState(item: WorkspaceNavItem): 'open' | 'closed' | null {
        if (!isGroup(item) || !item.children?.length) {
            return null;
        }

        return openGroup === item.key ? 'open' : 'closed';
    }

    function toggleGroup(key: WorkspaceNavGroupKey): void {
        setOpenGroup(openGroup === key ? null : key);
    }

    return (
        <div ref={ref} className={cn('flex h-full flex-col overflow-hidden bg-surface-sidebar font-ui text-fg-primary', className)}>
            <div className={cn('flex h-14 shrink-0 items-center border-b-[0.5px] border-edge', collapsed ? 'justify-center' : 'gap-3 pr-3 pl-[23px]')}>
                {!collapsed ? (
                    <>
                        <a href={page.props.appUrl} className={cn('flex min-w-0 items-center gap-3 rounded-[5px]', focusRing)}>
                            <span className="flex h-[18px] w-[15.93px] shrink-0 text-fg-primary" aria-hidden="true" dangerouslySetInnerHTML={{ __html: serverosMark }} />
                            <span className="truncate text-[14px]/5 font-medium tracking-[-0.015em] text-fg-primary">{page.props.name}</span>
                        </a>
                        <span className="flex-1" />
                        {collapsible ? (
                            <button
                                type="button"
                                className={cn(
                                    'flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[6px] text-fg-tertiary transition-colors hover:bg-surface-hover hover:text-fg-secondary',
                                    focusRing,
                                )}
                                aria-label={trans('Collapse sidebar')}
                                aria-expanded="true"
                                onClick={() => onToggle?.()}
                            >
                                <FilledIcon name="sidebar" />
                            </button>
                        ) : null}
                        {closable ? (
                            <button
                                type="button"
                                className={cn(
                                    'flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[6px] text-fg-tertiary transition-colors hover:bg-surface-hover hover:text-fg-secondary',
                                    focusRing,
                                )}
                                aria-label={trans('Close navigation')}
                                onClick={() => onClose?.()}
                            >
                                <X className="size-4" strokeWidth={1.6} />
                            </button>
                        ) : null}
                    </>
                ) : (
                    <button
                        type="button"
                        className={cn('group flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-fg-primary transition-colors hover:bg-surface-hover', focusRing)}
                        aria-label={trans('Expand sidebar')}
                        aria-expanded="false"
                        onClick={() => onToggle?.()}
                    >
                        <span className="flex h-[18px] w-[15.93px] group-hover:hidden group-focus-visible:hidden" aria-hidden="true" dangerouslySetInnerHTML={{ __html: serverosMark }} />
                        <span className="hidden text-fg-tertiary group-hover:flex group-focus-visible:flex">
                            <FilledIcon name="sidebar" />
                        </span>
                    </button>
                )}
            </div>

            <nav className="flex min-h-0 grow [scrollbar-width:thin] flex-col overflow-x-hidden overflow-y-auto" aria-label={trans('Workspace')}>
                <div className={cn('flex flex-col gap-1 pt-2.5 pb-3.5', collapsed ? 'items-center px-3' : 'px-3')}>
                    {!collapsed ? (
                        <div className="w-full pb-1.5">
                            <button
                                type="button"
                                className={cn(
                                    'flex h-8 w-full cursor-pointer items-center gap-2 rounded-[7px] border-[0.5px] border-edge-row bg-surface-well px-[9px] text-left shadow-[inset_0_1px_2px_rgb(0_0_0/0.4)] transition-colors hover:border-edge-field',
                                    focusRing,
                                )}
                                data-test="sidebar-search"
                                onClick={() => palette.show()}
                            >
                                <FilledIcon name="search-fill" size={14} className="text-fg-muted" />
                                <span className="min-w-0 flex-1 truncate text-[12.5px]/4 tracking-[-0.005em] text-fg-faint">{trans('Search')}</span>
                                <kbd
                                    className="flex h-[18px] shrink-0 items-center rounded-[4px] border-[0.5px] border-edge-control bg-surface-badge px-[5px] font-ui-mono text-[11px]/3.5 text-fg-tertiary dark:bg-[#1f1f1f] pointer-coarse:hidden"
                                    aria-hidden="true"
                                >
                                    ⌘K
                                </kbd>
                            </button>
                        </div>
                    ) : (
                        <button
                            type="button"
                            className={cn('flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-fg-tertiary transition-colors hover:bg-surface-hover hover:text-fg-secondary', focusRing)}
                            aria-label={trans('Search')}
                            onClick={() => palette.show()}
                        >
                            <FilledIcon name="search-fill" />
                        </button>
                    )}
                    {menu.map((item) => (
                        <Fragment key={item.key}>
                            <SidebarItem
                                label={item.label}
                                icon={item.icon}
                                href={item.href}
                                external={item.external}
                                current={item.current}
                                bright={item.bright}
                                badge={item.badge}
                                group={groupState(item)}
                                collapsed={collapsed}
                                className={cn(collapsed && 'w-8!')}
                                onToggle={() => {
                                    if (isGroup(item)) toggleGroup(item.key);
                                }}
                            />
                            {!collapsed && groupState(item) === 'open' && item.children?.length ? (
                                <div className="flex w-full flex-col">
                                    {item.children.map((child, index) => (
                                        <SidebarSubItem key={child.key} label={child.label} href={child.href} current={child.current} last={index === item.children!.length - 1} />
                                    ))}
                                </div>
                            ) : null}
                        </Fragment>
                    ))}
                </div>

                <div className="h-[0.5px] shrink-0 bg-edge" aria-hidden="true" />

                <div className={cn('flex flex-col gap-1 pt-2.5', collapsed ? 'items-center px-3 pb-3' : 'px-3')}>
                    {!collapsed ? <SectionLabel>{trans('Other')}</SectionLabel> : null}
                    {page.props.workspace ? (
                        <SidebarItem
                            label={trans('Ask AI')}
                            icon="sparkle-fill"
                            current={assistantOpen}
                            expanded={assistantOpen}
                            collapsed={collapsed}
                            className={cn(collapsed && 'w-8!')}
                            data-test="sidebar-ask-ai"
                            onSelect={toggleAssistant}
                        />
                    ) : null}
                    {other.map((item) => (
                        <SidebarItem
                            key={item.key}
                            label={item.label}
                            icon={item.icon}
                            href={item.href}
                            external={item.external}
                            current={item.current}
                            collapsed={collapsed}
                            className={cn(collapsed && 'w-8!')}
                        />
                    ))}
                </div>

                <div className="min-h-4 grow" />
            </nav>

            {!collapsed ? <SidebarNewDashboard /> : null}

            <div className={cn('shrink-0 border-t-[0.5px] border-edge', collapsed && 'flex justify-center py-2')}>
                <AccountMenu display={collapsed ? 'avatar' : 'sidebar'} side={collapsed ? 'right' : 'top'} align={collapsed ? 'end' : 'start'} />
            </div>
        </div>
    );
}
