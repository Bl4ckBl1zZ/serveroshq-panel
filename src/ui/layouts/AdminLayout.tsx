'use client';

/* eslint-disable @next/next/no-img-element -- the ServerOS mark, as in the Vue layout */
/** resources/js/layouts/AdminLayout.vue */
import { ArrowLeft, Search } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ComponentType, ReactNode } from 'react';
import ExtensionSlot from '@/ui/components/ExtensionSlot';
import NotchToaster from '@/ui/components/workspace/NotchToaster';
import { packageModules } from '@/ui/extensions';
import { adminIcon } from '@/ui/lib/adminIcons';
import { useEventListener, useWatch } from '@/ui/lib/hooks';
import { Link, router, usePage } from '@/ui/lib/inertia';
import { SolarLayoutDashboard as LayoutDashboard, SolarNotebookPen as NotebookPen, SolarPulse as Activity, SolarRocket as Rocket, SolarUsers as Users } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import { panelShadow } from '@/ui/lib/workspacePanel';

type AdminNavItem = {
    key: string;
    label: string;
    icon: string;
    href: string;
    components: string[];
    badge: string | null;
    external: boolean;
};

type IconComponent = ComponentType<{ className?: string; strokeWidth?: number | string }>;

type AdminLink = {
    label: string;
    icon: IconComponent;
    href: string;
    active: boolean;
    external: boolean;
    badge: number;
};

type AdminGroup = { key: string; label: string | null; items: AdminLink[] };

const groupLabels: Record<string, string | null> = {
    home: null,
    customers: 'Customers',
    growth: 'Growth',
    content: 'Content',
    platform: 'Platform',
};

const groupIcons: Record<string, IconComponent> = {
    home: LayoutDashboard,
    customers: Users,
    growth: Rocket,
    content: NotebookPen,
    platform: Activity,
};

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

function NavLink({ item }: { item: AdminLink }) {
    const className = cn(
        'sidebar-item flex h-7.5 shrink-0 items-center gap-2 rounded-[7px] px-2.5 text-[13px]/4 font-medium transition-colors duration-200',
        item.active ? 'bg-(--ds-hover) text-(--ds-text)' : 'text-(--ds-text-secondary) hover:bg-(--ds-hover) hover:text-(--ds-text)',
        focusRing,
    );
    const Icon = item.icon;
    const content = (
        <>
            <Icon className="size-[15px] shrink-0" strokeWidth={1.6} />
            <span className="truncate">{item.label}</span>
            {item.badge ? (
                <span className="ml-auto rounded-full bg-(--ds-blue) px-1.5 text-[10px]/4 font-semibold text-white tabular-nums" aria-label={`${item.badge} unread`}>
                    {item.badge}
                </span>
            ) : null}
        </>
    );

    return item.external ? (
        <a href={item.href} className={className} aria-current={item.active ? 'page' : undefined}>
            {content}
        </a>
    ) : (
        <Link href={item.href} className={className} aria-current={item.active ? 'page' : undefined}>
            {content}
        </Link>
    );
}

export default function AdminLayout({ children }: { children?: ReactNode; [prop: string]: unknown }) {
    const page = usePage<{
        auth: { user: { email: string; name: string } | null };
        staff: { admin: boolean; sales: boolean };
        adminNav: { key: string; items: AdminNavItem[] }[] | null;
    }>();

    const slotParts = packageModules<ComponentType<Record<string, unknown>>>('slots/layouts/AdminLayout');

    function isActive(item: AdminNavItem): boolean {
        return item.components.some((pattern) => (pattern.endsWith('*') ? page.component.startsWith(pattern.slice(0, -1)) : page.component === pattern));
    }

    function toLink(item: AdminNavItem): AdminLink {
        const badge = item.badge ? Number(page.props[item.badge] ?? 0) : 0;

        return {
            label: item.label,
            icon: adminIcon(item.icon) as IconComponent,
            href: item.href,
            active: isActive(item),
            external: item.external,
            badge,
        };
    }

    const allGroups: AdminGroup[] = (page.props.adminNav ?? [])
        .filter((group) => group.key !== 'tools')
        .map((group) => ({
            key: group.key,
            label: groupLabels[group.key] ?? null,
            items: group.items.map(toLink),
        }));

    const tools = (page.props.adminNav ?? []).filter((group) => group.key === 'tools').flatMap((group) => group.items.map(toLink));

    const groups: AdminGroup[] =
        page.props.staff?.admin === false
            ? [
                  {
                      key: 'sales',
                      label: null,
                      items: allGroups.flatMap((group) => group.items),
                  },
              ]
            : allGroups;

    const [chosen, setChosen] = useState<string | null>(null);
    const [query, setQuery] = useState('');
    useWatch(page.component, () => {
        setChosen(null);
        setQuery('');
    });
    const selected = groups.find((group) => group.key === chosen) ?? groups.find((group) => group.items.some((i) => i.active)) ?? groups[0];

    const searchInput = useRef<HTMLInputElement>(null);
    const q = query.trim().toLowerCase();
    const results = q ? groups.flatMap((group) => group.items.filter((item) => `${item.label} ${group.label ?? ''}`.toLowerCase().includes(q))) : [];
    const shown = query.trim() ? results : (selected?.items ?? []);

    function openFirst(): void {
        const first = results[0];
        if (!first) return;
        if (first.external) {
            window.location.assign(first.href);
        } else {
            router.visit(first.href);
        }
    }

    useEventListener(undefined, 'keydown', (event: KeyboardEvent) => {
        const target = event.target as HTMLElement | null;
        const typing = target?.closest('input, textarea, select, [contenteditable]') !== null;
        if ((event.key === 'k' && (event.metaKey || event.ctrlKey)) || (event.key === '/' && !typing)) {
            event.preventDefault();
            searchInput.current?.focus();
            searchInput.current?.select();
        }
    });

    return (
        <div className="ds-root flex h-dvh flex-col overflow-hidden bg-(--ds-frame) font-ui text-(--ds-text) antialiased lg:flex-row">
            <aside className="shrink-0 lg:w-52">
                <div className="flex h-full flex-col px-2.5 py-3">
                    <div className="mb-2 flex h-9 items-center gap-2.25 px-2.5">
                        <img src="/images/landing/serveros-logo.svg" alt="" className="size-4 shrink-0 object-contain invert dark:invert-0" />
                        <span className="text-[14px]/4 font-semibold tracking-[-0.01em]">ServerOS</span>
                        <span className="rounded-[4px] bg-(--ds-hover) px-1.5 text-[10px]/4 font-semibold tracking-wide text-(--ds-text-muted) uppercase">Admin</span>
                    </div>

                    <nav className="flex gap-px overflow-x-auto lg:hidden" aria-label="Admin">
                        {groups
                            .flatMap((g) => g.items)
                            .map((item) => (
                                <NavLink key={item.href} item={item} />
                            ))}
                    </nav>

                    <div className="hidden flex-col lg:mt-2 lg:flex">
                        <label className="flex h-8 items-center gap-2 rounded-[8px] border border-(--ds-border) bg-(--ds-panel) px-2.5 text-(--ds-text-muted) transition-colors focus-within:border-(--ds-border-focus) hover:border-(--ds-border-hover)">
                            <Search className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                            <input
                                ref={searchInput}
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                                type="search"
                                placeholder="Search"
                                aria-label="Search admin pages"
                                className="min-w-0 flex-1 bg-transparent text-[13px]/4 text-(--ds-text) outline-none placeholder:text-(--ds-text-faint) [&::-webkit-search-cancel-button]:hidden"
                                onKeyDown={(event) => {
                                    if (event.key === 'Enter') {
                                        event.preventDefault();
                                        openFirst();
                                    } else if (event.key === 'Escape') {
                                        setQuery('');
                                    }
                                }}
                            />
                            {!query ? (
                                <kbd className="rounded-[4px] border border-(--ds-border) px-1 font-ui text-[10.5px]/4 text-(--ds-text-faint)" aria-hidden="true">
                                    /
                                </kbd>
                            ) : null}
                        </label>

                        {groups.length > 1 && !query.trim() ? (
                            <nav aria-label="Category" className="mt-3 rounded-[10px] border border-(--ds-border) bg-(--ds-hover)/70 p-0.5">
                                <p className="px-2.5 pt-1.5 pb-1 text-[11.5px]/4 text-(--ds-text-faint)">Category</p>
                                <ul className="flex flex-col gap-px">
                                    {groups.map((group) => {
                                        const isSelected = group === selected;
                                        const GroupIcon = groupIcons[group.key];

                                        return (
                                            <li key={group.key}>
                                                <button
                                                    type="button"
                                                    className={cn(
                                                        'flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 text-left text-[13px]/4 font-medium transition-[color,background-color,box-shadow] duration-200',
                                                        isSelected
                                                            ? 'bg-(--ds-panel) text-(--ds-text) shadow-[0_0_0_1px_var(--ds-border),0_1px_2px_rgb(0_0_0/0.06)] dark:bg-(--ds-active)'
                                                            : 'text-(--ds-text-muted) hover:text-(--ds-text)',
                                                        focusRing,
                                                    )}
                                                    aria-pressed={isSelected}
                                                    onClick={() => setChosen(group.key)}
                                                >
                                                    {GroupIcon ? <GroupIcon className={cn('size-[15px] shrink-0 transition-colors duration-200', isSelected ? 'text-(--ds-blue)' : 'text-(--ds-text-faint)')} strokeWidth={1.6} /> : null}
                                                    {group.label ?? 'Home'}
                                                    {!isSelected && group.items.some((i) => i.badge) ? <span className="ml-auto size-1.5 rounded-full bg-(--ds-blue)" aria-label="unread" /> : null}
                                                </button>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </nav>
                        ) : null}

                        <nav aria-label={query.trim() ? 'Search results' : (selected?.label ?? 'Home')} className="mt-3 flex flex-col gap-px">
                            {shown.map((item) => (
                                <NavLink key={item.href} item={item} />
                            ))}
                            {query.trim() && !results.length ? <p className="px-2.5 py-1.5 text-[12.5px]/4 text-(--ds-text-faint)">Nothing matches “{query.trim()}”.</p> : null}
                        </nav>
                    </div>

                    <div className="mt-auto hidden flex-col gap-3 px-2.5 pt-4 lg:flex">
                        {tools.length ? (
                            <div className="-mx-1.5 flex items-center gap-0.5">
                                {tools.map((tool) => {
                                    const ToolIcon = tool.icon;

                                    return (
                                        <a
                                            key={tool.href}
                                            href={tool.href}
                                            target="_blank"
                                            rel="noopener"
                                            title={tool.label}
                                            aria-label={`${tool.label}, opens in a new tab`}
                                            className={cn('flex size-7 items-center justify-center rounded-[7px] text-(--ds-text-faint) transition-colors hover:bg-(--ds-hover) hover:text-(--ds-text)', focusRing)}
                                        >
                                            <ToolIcon className="size-[15px]" strokeWidth={1.6} />
                                        </a>
                                    );
                                })}
                            </div>
                        ) : null}
                        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a full load into the workspace, as in the Vue layout */}
                        <a href="/dashboard" className={cn('flex items-center gap-1.5 rounded-md text-[12px]/4 text-(--ds-text-muted) hover:text-(--ds-text)', focusRing)}>
                            <ArrowLeft className="size-3.5" strokeWidth={1.75} />
                            Your workspace
                        </a>
                        {page.props.auth.user ? <p className="truncate text-[11px]/4 text-(--ds-text-faint)">{page.props.auth.user.email}</p> : null}
                    </div>
                </div>
            </aside>

            <div className="relative flex min-h-0 min-w-0 grow px-2 pb-2 lg:py-2 lg:pr-2 lg:pl-0">
                <main id="main" className="min-h-0 min-w-0 grow overflow-y-auto overscroll-contain rounded-[10px] bg-(--ds-panel)" style={{ boxShadow: panelShadow }}>
                    {children}
                    <ExtensionSlot name="layouts/AdminLayout/main-end" parts={slotParts} />
                </main>
                <ExtensionSlot name="layouts/AdminLayout/after-main" parts={slotParts} />
            </div>

            <NotchToaster />
        </div>
    );
}
