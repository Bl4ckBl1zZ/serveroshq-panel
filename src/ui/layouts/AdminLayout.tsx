'use client';

/** resources/js/layouts/AdminLayout.vue */
import { Menu } from 'lucide-react';
import { useState } from 'react';
import type { ComponentType, ReactNode } from 'react';
import { currentAdminPage, useAdminNav } from '@/ui/components/admin/adminNav';
import AdminSearch from '@/ui/components/admin/AdminSearch';
import AdminSidebar from '@/ui/components/admin/AdminSidebar';
import serverosMark from '@/ui/components/dash/assets/serveros-mark.svg';
import DashBreadcrumb from '@/ui/components/dash/DashBreadcrumb';
import ExtensionSlot from '@/ui/components/ExtensionSlot';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/ui/components/ui/sheet';
import AccountMenu from '@/ui/components/workspace/AccountMenu';
import NotchToaster from '@/ui/components/workspace/NotchToaster';
import ShellPixels from '@/ui/components/workspace/shell/ShellPixels';
import type { DashCrumb } from '@/ui/composables/useDashShell';
import { useDashShell } from '@/ui/composables/useDashShell';
import { useMarkDesign } from '@/ui/composables/useMarkDesign';
import { packageModules } from '@/ui/extensions';
import { useEventListener, useWatch } from '@/ui/lib/hooks';
import { usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

// The admin, in the new dashboard's frame: the pixel corner and a top bar with search, a sidebar with
// every admin page in sight, and each page in the panel under a header with its breadcrumb. Pages
// put their buttons in that header with <DashHeader>, as a workspace's pages do.

const slotParts = packageModules<ComponentType<Record<string, unknown>>>('slots/layouts/AdminLayout');

const iconButton =
    'flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] text-fg-tertiary transition-colors hover:bg-surface-hover hover:text-fg-secondary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)';

export default function AdminLayout({ children }: { children?: ReactNode; [prop: string]: unknown }) {
    const page = usePage();
    const current = currentAdminPage(useAdminNav());
    const shell = useDashShell();
    const [searching, setSearching] = useState(false);
    const [mobileOpen, setMobileOpen] = useState(false);

    // The new dashboard's colours hang off this class, as on a workspace's pages. The admin has no
    // classic frame, so it's there whichever design the account is on.
    useMarkDesign(true);

    const crumbs: DashCrumb[] =
        shell.crumbs ??
        (current ? [...(current.group ? [{ label: current.group }] : []), { label: current.leaf.label, href: current.leaf.href }] : [{ label: 'Admin', href: '/admin' }]);

    useWatch(page.url, () => setMobileOpen(false));

    useEventListener(undefined, 'keydown', (event: KeyboardEvent) => {
        const target = event.target as HTMLElement | null;
        const typing = target?.closest?.('input, textarea, select, [contenteditable]') != null;
        if ((event.key === 'k' && (event.metaKey || event.ctrlKey)) || (event.key === '/' && !typing)) {
            event.preventDefault();
            setSearching(!searching);
        }
    });

    return (
        <div className="ds-root admin-shell relative flex h-dvh flex-col overflow-hidden bg-surface-ground font-ui text-fg-primary antialiased">
            <a
                href="#main"
                className="sr-only z-50 rounded-[6px] bg-surface-raised px-3 py-1.5 text-xs focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:outline-2 focus:outline-(--ds-ring)"
            >
                {' Skip to content '}
            </a>

            <ShellPixels />

            <header className="relative z-10 grid h-12 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-4 pr-2 pl-3 max-md:grid-cols-[1fr_auto]">
                <div className="flex min-w-0 items-center gap-1">
                    <button type="button" className={cn('lg:hidden', iconButton)} aria-label="Open navigation" onClick={() => setMobileOpen(true)}>
                        <Menu className="size-[18px]" strokeWidth={1.6} />
                    </button>
                    {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a full load, as in the Vue layout */}
                    <a
                        href="/admin"
                        className="flex size-8 shrink-0 items-center justify-center rounded-[8px] text-fg-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)"
                        aria-label="Admin overview"
                    >
                        <span className="flex h-[18px] w-[15.93px]" aria-hidden="true" dangerouslySetInnerHTML={{ __html: serverosMark }} />
                    </a>
                    <span className="mr-1.5 ml-0.5 h-4 w-px shrink-0 rotate-[18deg] bg-edge-strong" aria-hidden="true" />
                    <span className="truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">Admin</span>
                </div>

                <button
                    type="button"
                    className="group flex h-8 w-[min(460px,38vw)] cursor-pointer items-center gap-2 rounded-[10px] border-[0.5px] border-edge-control bg-surface-main px-2.5 text-left shadow-[0_1px_2px_rgb(16_18_40/0.05)] transition-colors hover:border-edge-strong focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring) max-md:hidden dark:border-white/12 dark:bg-surface-raised dark:shadow-none dark:hover:border-white/20"
                    aria-haspopup="dialog"
                    onClick={() => setSearching(true)}
                >
                    <FilledIcon name="search-fill" size={14} className="text-fg-muted" />
                    <span className="min-w-0 flex-1 truncate text-[13px]/5 tracking-[-0.005em] text-fg-muted transition-colors group-hover:text-fg-tertiary">Search pages, people and workspaces…</span>
                    <kbd
                        className="flex h-[18px] shrink-0 items-center rounded-[5px] border-[0.5px] border-edge-control bg-surface-badge px-[5px] font-ui-mono text-[11px]/3.5 text-fg-tertiary dark:border-white/12 dark:bg-white/[0.06] pointer-coarse:hidden"
                        aria-hidden="true"
                    >
                        ⌘K
                    </kbd>
                </button>

                <div className="flex min-w-0 items-center justify-end gap-1">
                    <button
                        type="button"
                        className="mr-1 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] bg-surface-main text-fg-tertiary shadow-panel ring-[0.5px] ring-edge-panel hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring) md:hidden"
                        aria-label="Search"
                        aria-haspopup="dialog"
                        onClick={() => setSearching(true)}
                    >
                        <FilledIcon name="search-fill" />
                    </button>
                    <AccountMenu display="avatar" side="bottom" align="end" />
                </div>
            </header>

            <div className="relative z-10 flex min-h-0 flex-1 pr-2 pb-2 max-lg:p-0">
                <aside className="hidden w-[248px] shrink-0 lg:block">
                    <AdminSidebar />
                </aside>

                <div className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[12px] border-[0.5px] border-edge-panel bg-surface-main shadow-panel max-lg:rounded-none max-lg:border-x-0 max-lg:border-b-0">
                    <header className="flex h-12 shrink-0 items-center gap-2.5 border-b-[0.5px] border-edge bg-surface-main pr-4 pl-5 font-ui max-lg:pl-4 max-sm:h-auto max-sm:min-h-12 max-sm:flex-wrap max-sm:gap-y-2 max-sm:py-2">
                        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2.5 overflow-hidden">
                            <DashBreadcrumb crumbs={crumbs} leading={false} />
                        </nav>
                        <div id="dash-header-meta" className="flex min-w-0 items-center gap-2 empty:hidden max-md:hidden" />
                        <span className="min-w-0 flex-1" />
                        <div id="dash-header-actions" className="flex shrink-0 items-center gap-2 empty:hidden max-sm:min-w-0 max-sm:shrink max-sm:flex-wrap" />
                    </header>

                    {/* scroll-region: Inertia resets (or keeps) its scroll between pages, as it does the window's. */}
                    <main id="main" scroll-region="" className="relative min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
                        {children}
                        <ExtensionSlot name="layouts/AdminLayout/main-end" parts={slotParts} />
                    </main>
                </div>
                <ExtensionSlot name="layouts/AdminLayout/after-main" parts={slotParts} />
            </div>

            <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
                <SheetContent
                    side="left"
                    className="w-[264px] gap-0 border-edge bg-surface-ground p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] font-ui text-fg-primary [&>button]:hidden"
                >
                    <SheetTitle className="sr-only">Navigation</SheetTitle>
                    <SheetDescription className="sr-only">Admin pages</SheetDescription>
                    <AdminSidebar className="pt-2" />
                </SheetContent>
            </Sheet>

            <AdminSearch open={searching} onOpenChange={setSearching} />
            <NotchToaster />
        </div>
    );
}
