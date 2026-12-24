'use client';

/** resources/js/layouts/WorkspaceLayout.vue (its <style scoped> is in styles/components.css). */
import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/ui/components/ui/sheet';
import NotchToaster from '@/ui/components/workspace/NotchToaster';
import PageLoadingSkeleton from '@/ui/components/workspace/PageLoadingSkeleton';
import AppHeader from '@/ui/components/workspace/shell/AppHeader';
import AppSidebar from '@/ui/components/workspace/shell/AppSidebar';
import SubscriptionBanner from '@/ui/components/workspace/SubscriptionBanner';
import ThemeDraftBar from '@/ui/components/workspace/ThemeDraftBar';
import WorkspacePageSkeleton from '@/ui/components/workspace/WorkspacePageSkeleton';
import { useAssistant } from '@/ui/composables/useAssistant';
import { commandPaletteOpen, useCommandPalette } from '@/ui/composables/useCommandPalette';
import { useDashShell } from '@/ui/composables/useDashShell';
import { usePageLoading } from '@/ui/composables/usePageLoading';
import { usePanelUpdates } from '@/ui/composables/usePanelUpdates';
import { useSubscriptionNotice } from '@/ui/composables/useSubscriptionNotice';
import { useWorkspaceSwitch } from '@/ui/composables/useWorkspaceSwitch';
import { focusWhenReady } from '@/ui/lib/focusWhenReady';
import { useMediaQuery, useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { Transition } from '@/ui/lib/transition';
import { cn } from '@/ui/lib/utils';
import { preloadWorkspacePages } from '@/ui/pages/resolve';

const AgentsSidebar = lazy(() => import('@/ui/components/agents/AgentsSidebar'));
const AssistantPanel = lazy(() => import('@/ui/components/workspace/AssistantPanel'));
const CommandPalette = lazy(() => import('@/ui/components/workspace/CommandPalette'));
const WhatsNewDialog = lazy(() => import('@/ui/components/workspace/WhatsNewDialog'));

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
    const { switchingTo } = useWorkspaceSwitch();
    const { loading: pageLoading, shape: pageShape } = usePageLoading();
    const { open: searching, setOpen: setSearching } = useCommandPalette();
    const [mobileOpen, setMobileOpen] = useState(false);

    // A task's own page keeps the agents sidebar (its other tasks, like threads). The Agents
    // overview is a page of the workspace like any other, on the workspace's sidebar.
    const inAgents = page.component === 'workspace/AgentTaskShow';

    const sidebarMode = shell.sidebar ?? (NO_SIDEBAR.includes(page.component) ? 'none' : 'app');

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
            focusAssistant();
            return cancelFocus;
        }
    });

    useWatch(searching, (open) => {
        if (open) {
            setMobileOpen(false);
        }
    });

    useWatch(page.url, () => {
        setMobileOpen(false);
    });

    const glowOn = assistantActivity === 'working' || assistantActivity === 'waiting';

    return (
        <div className={cn('ds-root flex h-dvh flex-col overflow-hidden', subscriptionNotice?.tone === 'urgent' ? 'bg-(--ds-amber-bg)' : 'bg-surface-sidebar')}>
            <SubscriptionBanner />
            <div className="relative flex min-h-0 flex-1 overflow-hidden bg-surface-main font-ui text-fg-primary antialiased">
                <a
                    href="#main"
                    className="sr-only z-50 rounded-[6px] bg-surface-raised px-3 py-1.5 text-xs focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:outline-2 focus:outline-(--ds-ring)"
                >
                    {' ' + trans('Skip to content') + ' '}
                </a>

                <aside
                    data-theme-part="sidebar"
                    className={cn(
                        'relative hidden shrink-0 border-r-[0.5px] border-edge bg-surface-sidebar transition-[width] duration-200 ease-out motion-reduce:transition-none lg:block',
                        collapsed && sidebarMode === 'app' ? 'w-14' : 'w-[224px]',
                    )}
                    style={sidebarMode === 'none' ? { display: 'none' } : undefined}
                >
                    <div id="dash-sidebar-custom" className="h-full overflow-hidden" style={sidebarMode === 'custom' ? undefined : { display: 'none' }} />
                    {sidebarMode === 'app' ? (
                        <div className="relative h-full overflow-hidden">
                            <Transition name={inAgents ? 'side-to-agents' : 'side-to-servers'}>
                                {inAgents ? (
                                    <div key="agents" className="absolute inset-0">
                                        <Suspense fallback={null}>
                                            <AgentsSidebar collapsed={collapsed} collapsible onToggle={toggleCollapsed} />
                                        </Suspense>
                                    </div>
                                ) : (
                                    <div key="servers" className="absolute inset-0">
                                        <AppSidebar collapsed={collapsed} collapsible onToggle={toggleCollapsed} />
                                    </div>
                                )}
                            </Transition>
                        </div>
                    ) : null}
                </aside>

                <div data-theme-part="content" className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col bg-surface-main">
                    <AppHeader data-theme-part="topbar" className={cn(ownHeader && 'lg:hidden')} onMenu={() => setMobileOpen(true)} />

                    <main id="main" data-theme-part="main" className="relative isolate flex min-h-0 min-w-0 grow flex-col overflow-hidden">
                        <div
                            className={cn('assistant-page-glow pointer-events-none absolute inset-0 z-20 rounded-[inherit]', glowOn && 'is-on')}
                            style={
                                {
                                    '--assistant-page-glow': assistantActivity === 'waiting' ? '245 158 11' : '0 229 214',
                                } as CSSProperties
                            }
                            aria-hidden="true"
                        />
                        <div className="min-h-0 grow overflow-y-auto overscroll-contain">{switchingTo ? <WorkspacePageSkeleton /> : children}</div>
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
                        )}
                        style={{
                            width: assistantOpen ? (assistantExpanded ? '50%' : '400px') : '0px',
                        }}
                        inert={!assistantOpen}
                        onKeyDown={(event) => {
                            if (event.key === 'Escape') setAssistantOpen(false);
                        }}
                    >
                        <div className={cn('h-full overflow-hidden border-l-[0.5px] border-edge bg-surface-main', assistantExpanded ? 'w-full min-w-[400px]' : 'w-[400px]')}>
                            {assistantLoaded ? (
                                <Suspense fallback={null}>
                                    <AssistantPanel ref={assistantRef} onClose={() => setAssistantOpen(false)} />
                                </Suspense>
                            ) : null}
                        </div>
                    </div>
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
