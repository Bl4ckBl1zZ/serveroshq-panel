'use client';

/** resources/js/layouts/WorkspaceLayout.vue (its <style scoped> is in styles/components.css). */
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ComponentType, CSSProperties, ReactNode } from 'react';
import ExtensionSlot from '@/ui/components/ExtensionSlot';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/ui/components/ui/sheet';
import NotchToaster from '@/ui/components/workspace/NotchToaster';
import PageLoadingSkeleton from '@/ui/components/workspace/PageLoadingSkeleton';
import AppHeader from '@/ui/components/workspace/shell/AppHeader';
import AppSidebar from '@/ui/components/workspace/shell/AppSidebar';
import DropToDeploy from '@/ui/components/workspace/shell/DropToDeploy';
import PaneledSidebar from '@/ui/components/workspace/shell/PaneledSidebar';
import ShellPixels from '@/ui/components/workspace/shell/ShellPixels';
import ShellRail from '@/ui/components/workspace/shell/ShellRail';
import ShellTopBar from '@/ui/components/workspace/shell/ShellTopBar';
import ConnectionBar from '@/ui/components/workspace/shell/mobile/ConnectionBar';
import MobileMoreSheet from '@/ui/components/workspace/shell/mobile/MobileMoreSheet';
import MobileTabBar from '@/ui/components/workspace/shell/mobile/MobileTabBar';
import PullIndicator from '@/ui/components/workspace/shell/mobile/PullIndicator';
import { usePullToRefresh } from '@/ui/components/workspace/shell/mobile/usePullToRefresh';
import SubscriptionBanner from '@/ui/components/workspace/SubscriptionBanner';
import ThemeDraftBar from '@/ui/components/workspace/ThemeDraftBar';
import WorkspacePageSkeleton from '@/ui/components/workspace/WorkspacePageSkeleton';
import { useAssistant } from '@/ui/composables/useAssistant';
import { commandPaletteOpen, useCommandPalette } from '@/ui/composables/useCommandPalette';
import { useDashboardDesign } from '@/ui/composables/useDashboardDesign';
import { useDashShell } from '@/ui/composables/useDashShell';
import { useKeyboardInset } from '@/ui/composables/useKeyboardInset';
import { useMobileLayout } from '@/ui/composables/useMobileLayout';
import { usePageLoading } from '@/ui/composables/usePageLoading';
import { usePanelUpdates } from '@/ui/composables/usePanelUpdates';
import { useShellRail } from '@/ui/composables/useShellRail';
import { useSubscriptionNotice } from '@/ui/composables/useSubscriptionNotice';
import { useWorkspaceSwitch } from '@/ui/composables/useWorkspaceSwitch';
import { packageModules } from '@/ui/extensions';
import { focusWhenReady } from '@/ui/lib/focusWhenReady';
import { useMediaQuery, useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { Transition } from '@/ui/lib/transition';
import { cn } from '@/ui/lib/utils';
import { preloadWorkspacePages } from '@/ui/pages/resolve';

// Dialogs and panels an extension shows over any workspace page (opened from its menu items).
const overlayParts = packageModules<ComponentType<Record<string, unknown>>>('slots/layouts/WorkspaceLayout');

const AgentsSidebar = lazy(() => import('@/ui/components/agents/AgentsSidebar'));
const AssistantPanel = lazy(() => import('@/ui/components/workspace/AssistantPanel'));
const CommandPalette = lazy(() => import('@/ui/components/workspace/CommandPalette'));
const WhatsNewDialog = lazy(() => import('@/ui/components/workspace/WhatsNewDialog'));

// Before paint, so a page never shows a frame in the other design's colours.
const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const NO_SIDEBAR = ['workspace/WorkflowEditor'];
const OWN_HEADER = ['workspace/AgentTaskShow'];

const COLLAPSED_KEY = 'workspace-sidebar-collapsed';

// The collapsed sidebar, kept in localStorage: read once the page is in the browser.
let collapsedNow: boolean | null = null;
const collapsedListeners = new Set<() => void>();

function readCollapsed(): boolean {
    if (collapsedNow === null) {
        try {
            collapsedNow = window.localStorage.getItem(COLLAPSED_KEY) === '1';
        } catch {
            collapsedNow = false;
        }
    }

    return collapsedNow;
}

function toggleCollapsed(): void {
    collapsedNow = !readCollapsed();
    collapsedListeners.forEach((listener) => listener());

    try {
        window.localStorage.setItem(COLLAPSED_KEY, collapsedNow ? '1' : '0');
    } catch {
        // private mode: collapsed for this visit
    }
}

function subscribeCollapsed(listener: () => void): () => void {
    collapsedListeners.add(listener);
    return () => collapsedListeners.delete(listener);
}

export default function WorkspaceLayout({ children }: { children?: ReactNode; [prop: string]: unknown }) {
    const subscriptionNotice = useSubscriptionNotice();
    usePanelUpdates();

    const page = usePage();
    const shell = useDashShell();
    const { isNew: paneled } = useDashboardDesign();
    const { hidden: railHidden } = useShellRail();
    const { switchingTo } = useWorkspaceSwitch();
    const { loading: pageLoading, shape: pageShape } = usePageLoading();
    const { open: searching, setOpen: setSearching } = useCommandPalette();
    const [mobileOpen, setMobileOpen] = useState(false);

    // The phone layout (SERVEROS_MOBILE), under 768px: a tab bar with More for the rest of the
    // sidebar, pull to refresh on the page, and a line when the panel can't be reached.
    const phone = useMobileLayout();
    const [moreOpen, setMoreOpen] = useState(false);
    const scroller = useRef<HTMLDivElement>(null);
    const pull = usePullToRefresh(scroller, phone);
    useKeyboardInset(phone);

    // A task's own page keeps the agents sidebar (its other tasks, like threads). The Agents
    // overview is a page of the workspace like any other, on the workspace's sidebar.
    const inAgents = page.component === 'workspace/AgentTaskShow';

    const askedMode = shell.sidebar ?? (NO_SIDEBAR.includes(page.component) ? 'none' : 'app');
    // The new dashboard keeps one sidebar on every page: Settings' own list is part of it.
    const sidebarMode = paneled && askedMode === 'custom' ? 'app' : askedMode;

    const ownHeader = OWN_HEADER.includes(page.component);

    const collapsed = useSyncExternalStore(subscribeCollapsed, readCollapsed, () => false);

    const { open: assistantOpen, setOpen: setAssistantOpen, expanded: assistantExpanded, toggle: toggleAssistant, activity: assistantActivity } = useAssistant();

    const isDesktop = useMediaQuery('(min-width: 64rem)');
    // On first open the panel's code may still be loading when the slide-in ends, so focus
    // waits for whichever comes last instead of a fixed timer.
    const [{ ref: assistantRef, request: focusAssistant, cancel: cancelFocus }] = useState(() => focusWhenReady(220));

    // Mounted, and their code loaded, from the first time they open.
    const [assistantLoaded, setAssistantLoaded] = useState(assistantOpen);
    const [paletteLoaded, setPaletteLoaded] = useState(searching);
    if (assistantOpen && !assistantLoaded) setAssistantLoaded(true);
    if (searching && !paletteLoaded) setPaletteLoaded(true);

    // The new dashboard's colours live on <html>, so menus and dialogs outside the layout get them too.
    // The server sets the class for the first page (src/app/layout.tsx).
    useIsoLayoutEffect(() => {
        document.documentElement.classList.toggle('dash-new', paneled);
        return () => document.documentElement.classList.remove('dash-new');
    }, [paneled]);

    // On <html>, so dialogs, which open outside the layout, turn into bottom sheets too (app.css).
    useIsoLayoutEffect(() => {
        document.documentElement.classList.toggle('mobile-ui', phone);
        return () => document.documentElement.classList.remove('mobile-ui');
    }, [phone]);

    useEffect(() => preloadWorkspacePages(), []);

    useEffect(() => {
        function onShortcut(event: KeyboardEvent): void {
            if (!event.metaKey && !event.ctrlKey) return;

            const key = event.key.toLowerCase();

            if (key === 'j') {
                event.preventDefault();
                toggleAssistant();
            } else if (key === 'k') {
                event.preventDefault();
                setSearching(!commandPaletteOpen.value);
            }
        }

        window.addEventListener('keydown', onShortcut);
        return () => window.removeEventListener('keydown', onShortcut);
    }, [toggleAssistant, setSearching]);

    useWatch(assistantOpen, (open) => {
        if (open) {
            setMobileOpen(false);
            setMoreOpen(false);
            focusAssistant();
            return cancelFocus;
        }
    });

    useWatch(searching, (open) => {
        if (open) {
            setMobileOpen(false);
            setMoreOpen(false);
        }
    });

    useWatch(page.url, () => {
        setMobileOpen(false);
        setMoreOpen(false);
    });

    const glowOn = assistantActivity === 'working' || assistantActivity === 'waiting';

    const sidebarKey = inAgents ? 'agents' : paneled ? 'paneled' : 'servers';

    return (
        <div
            className={cn('ds-root flex h-dvh flex-col overflow-hidden', paneled ? 'bg-surface-ground' : subscriptionNotice?.tone === 'urgent' ? 'bg-(--ds-amber-bg)' : 'bg-surface-sidebar')}
            style={
                phone
                    ? ({ paddingLeft: 'env(safe-area-inset-left)', paddingRight: 'env(safe-area-inset-right)', '--mobile-tabbar': '56px' } as CSSProperties)
                    : undefined
            }
        >
            <SubscriptionBanner />
            <div
                className={cn('relative flex min-h-0 flex-1 overflow-hidden font-ui text-fg-primary antialiased', paneled ? 'flex-col bg-surface-ground' : 'bg-surface-main')}
                style={{ '--rail-offset': paneled ? '7rem' : '3.5rem' } as CSSProperties}
            >
                <a
                    href="#main"
                    className="sr-only z-50 rounded-[6px] bg-surface-raised px-3 py-1.5 text-xs focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:outline-2 focus:outline-(--ds-ring)"
                >
                    {' ' + trans('Skip to content') + ' '}
                </a>

                {paneled ? (
                    <>
                        <ShellPixels />
                        <ShellTopBar data-theme-part="topbar" collapsed={collapsed} onMenu={() => setMobileOpen(true)} onToggle={toggleCollapsed} />
                    </>
                ) : null}

                <div className={paneled ? 'relative z-10 flex min-h-0 flex-1 pr-2 pb-2 max-lg:p-0' : 'contents'}>
                    <aside
                        data-theme-part="sidebar"
                        className={cn(
                            'relative hidden shrink-0 transition-[width] duration-200 ease-out motion-reduce:transition-none lg:block',
                            !paneled && 'border-r-[0.5px] border-edge bg-surface-sidebar',
                            collapsed && sidebarMode === 'app' ? (paneled ? 'w-[60px]' : 'w-14') : paneled ? 'w-[248px]' : 'w-[224px]',
                        )}
                        style={sidebarMode === 'none' ? { display: 'none' } : undefined}
                    >
                        <div id="dash-sidebar-custom" className="h-full overflow-hidden" style={sidebarMode === 'custom' ? undefined : { display: 'none' }} />
                        {sidebarMode === 'app' ? (
                            <div className="relative h-full overflow-hidden">
                                <Transition name={inAgents ? 'side-to-agents' : 'side-to-servers'}>
                                    <div key={sidebarKey} className="absolute inset-0">
                                        {inAgents ? (
                                            <Suspense fallback={null}>
                                                <AgentsSidebar collapsed={collapsed} collapsible onToggle={toggleCollapsed} />
                                            </Suspense>
                                        ) : paneled ? (
                                            <PaneledSidebar collapsed={collapsed} />
                                        ) : (
                                            <AppSidebar collapsed={collapsed} collapsible onToggle={toggleCollapsed} />
                                        )}
                                    </div>
                                </Transition>
                            </div>
                        ) : null}
                    </aside>

                    <div
                        data-theme-part="content"
                        className={cn(
                            'relative isolate flex min-h-0 min-w-0 flex-1 flex-col bg-surface-main',
                            paneled && 'overflow-hidden rounded-[12px] border-[0.5px] border-edge-panel shadow-panel max-lg:rounded-none max-lg:border-x-0 max-lg:border-b-0',
                            paneled && sidebarMode === 'none' && 'lg:ml-2',
                        )}
                    >
                        <AppHeader data-theme-part={paneled ? undefined : 'topbar'} inPanel={paneled} className={cn(ownHeader && 'lg:hidden')} onMenu={() => setMobileOpen(true)} />

                        <main id="main" data-theme-part="main" className="relative isolate flex min-h-0 min-w-0 grow flex-col overflow-hidden">
                            {phone ? (
                                <>
                                    <ConnectionBar />
                                    <PullIndicator distance={pull.distance} refreshing={pull.refreshing} />
                                </>
                            ) : null}
                            <div
                                className={cn('assistant-page-glow pointer-events-none absolute inset-0 z-20 rounded-[inherit]', glowOn && 'is-on')}
                                style={
                                    {
                                        '--assistant-page-glow': assistantActivity === 'waiting' ? '245 158 11' : '0 229 214',
                                    } as CSSProperties
                                }
                                aria-hidden="true"
                            />
                            <div
                                ref={scroller}
                                className={cn(
                                    'min-h-0 grow overflow-y-auto overscroll-contain',
                                    !pull.dragging && 'transition-transform duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                                )}
                                style={pull.distance ? { transform: `translateY(${pull.distance}px)` } : undefined}
                            >
                                {switchingTo ? <WorkspacePageSkeleton /> : children}
                            </div>
                            <Transition name="page-skeleton-fade">{pageLoading && !switchingTo ? <PageLoadingSkeleton shape={pageShape} className="absolute inset-0 z-10 overflow-hidden" /> : null}</Transition>
                        </main>
                    </div>

                    {isDesktop ? (
                        <div
                            id="assistant-panel"
                            data-theme-part="assistant"
                            className={cn(
                                'hidden shrink-0 overflow-hidden transition-[width,opacity] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none lg:block',
                                assistantOpen ? 'opacity-100' : 'pointer-events-none opacity-0',
                                paneled && 'pl-2',
                            )}
                            style={{
                                width: assistantOpen ? (assistantExpanded ? '50%' : paneled ? '408px' : '400px') : '0px',
                            }}
                            inert={!assistantOpen}
                            onKeyDown={(event) => {
                                if (event.key === 'Escape') setAssistantOpen(false);
                            }}
                        >
                            <div
                                className={cn(
                                    'h-full overflow-hidden bg-surface-main',
                                    assistantExpanded ? 'w-full min-w-[400px]' : 'w-[400px]',
                                    paneled ? 'rounded-[12px] border-[0.5px] border-edge-panel shadow-panel' : 'border-l-[0.5px] border-edge',
                                )}
                            >
                                {assistantLoaded ? (
                                    <Suspense fallback={null}>
                                        <AssistantPanel ref={assistantRef} onClose={() => setAssistantOpen(false)} />
                                    </Suspense>
                                ) : null}
                            </div>
                        </div>
                    ) : null}

                    {paneled && !railHidden ? <ShellRail className="max-lg:hidden" /> : null}
                </div>

                {phone ? (
                    <>
                        <MobileTabBar moreOpen={moreOpen} onMore={() => setMoreOpen(true)} />
                        <MobileMoreSheet open={moreOpen} onOpenChange={setMoreOpen} />
                    </>
                ) : null}

                <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
                    <SheetContent
                        side="left"
                        className="w-[264px] gap-0 border-edge bg-surface-sidebar p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] font-ui text-fg-primary [&>button]:hidden"
                    >
                        <SheetTitle className="sr-only">{trans('Navigation')}</SheetTitle>
                        <SheetDescription className="sr-only">{' ' + trans('Workspace navigation and account menu') + ' '}</SheetDescription>
                        {inAgents ? (
                            <Suspense fallback={null}>
                                <AgentsSidebar closable onClose={() => setMobileOpen(false)} />
                            </Suspense>
                        ) : paneled ? (
                            <PaneledSidebar className="pt-2" />
                        ) : (
                            <AppSidebar closable onClose={() => setMobileOpen(false)} />
                        )}
                    </SheetContent>
                </Sheet>

                <Sheet open={assistantOpen && !isDesktop} onOpenChange={(value) => setAssistantOpen(value)}>
                    <SheetContent side="right" data-assistant-sheet className="w-full gap-0 border-edge bg-surface-main p-0 sm:max-w-[420px] [&>button]:hidden">
                        <SheetTitle className="sr-only">{trans('Ask AI')}</SheetTitle>
                        <SheetDescription className="sr-only">{' ' + trans('Ask questions and get things done in your workspace') + ' '}</SheetDescription>
                        <Suspense fallback={null}>
                            <AssistantPanel ref={assistantRef} onClose={() => setAssistantOpen(false)} />
                        </Suspense>
                    </SheetContent>
                </Sheet>

                {paneled ? <DropToDeploy /> : null}
                <ExtensionSlot name="layouts/WorkspaceLayout/overlays" parts={overlayParts} />
                {paletteLoaded ? (
                    <Suspense fallback={null}>
                        <CommandPalette open={searching} onOpenChange={setSearching} manageShortcut={false} />
                    </Suspense>
                ) : null}
                <Suspense fallback={null}>
                    <WhatsNewDialog />
                </Suspense>
                <NotchToaster />
                <ThemeDraftBar />
            </div>
        </div>
    );
}
