'use client';

/* eslint-disable @next/next/no-img-element -- the ServerOS mark, as in the Vue layout */
/** resources/js/layouts/AccountLayout.vue */
import { Search } from 'lucide-react';
import { lazy, Suspense } from 'react';
import type { ReactNode } from 'react';
import serverosMark from '@/ui/components/dash/assets/serveros-mark.svg';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import AccountMenu from '@/ui/components/workspace/AccountMenu';
import NotchToaster from '@/ui/components/workspace/NotchToaster';
import ShellPixels from '@/ui/components/workspace/shell/ShellPixels';
import { useCommandPalette } from '@/ui/composables/useCommandPalette';
import { useDashboardDesign } from '@/ui/composables/useDashboardDesign';
import { useMarkDesign } from '@/ui/composables/useMarkDesign';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { panelShadow } from '@/ui/lib/workspacePanel';
import type { SharedProps } from '@/ui/types';

const CommandPalette = lazy(() => import('@/ui/components/workspace/CommandPalette'));

// Pages that belong to the account rather than a workspace (the list of workspaces). On the new
// dashboard they get its frame: the pixel corner, the top bar and the panel, without a sidebar,
// since there's no workspace to find your way around yet. On the classic one, the classic frame.

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

export default function AccountLayout({ children }: { children?: ReactNode; [prop: string]: unknown }) {
    const page = usePage<SharedProps>();
    const { open: searching, setOpen: setSearching, show: search } = useCommandPalette();
    const { isNew: paneled } = useDashboardDesign();
    useMarkDesign(paneled);

    if (paneled) {
        return (
            <div className="ds-root relative flex h-dvh flex-col overflow-hidden bg-surface-ground font-ui text-fg-primary antialiased">
                <a
                    href="#main"
                    className="sr-only z-50 rounded-[6px] bg-surface-raised px-3 py-1.5 text-xs focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:outline-2 focus:outline-(--ds-ring)"
                >
                    {' ' + trans('Skip to content') + ' '}
                </a>

                <ShellPixels />

                <header className="relative z-10 grid h-12 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-4 pr-2 pl-3 max-md:grid-cols-[1fr_auto]">
                    <div className="flex min-w-0 items-center gap-1">
                        <a
                            href={page.props.appUrl}
                            className="flex size-8 shrink-0 items-center justify-center rounded-[8px] text-fg-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)"
                            aria-label={page.props.name}
                        >
                            <span className="flex h-[18px] w-[15.93px]" aria-hidden="true" dangerouslySetInnerHTML={{ __html: serverosMark }} />
                        </a>
                        <span className="mr-1.5 ml-0.5 h-4 w-px shrink-0 rotate-[18deg] bg-edge-strong" aria-hidden="true" />
                        <span className="truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Workspaces')}</span>
                    </div>

                    <button
                        type="button"
                        className="group flex h-8 w-[min(460px,38vw)] cursor-pointer items-center gap-2 rounded-[10px] border-[0.5px] border-edge-control bg-surface-main px-2.5 text-left shadow-[0_1px_2px_rgb(16_18_40/0.05)] transition-colors hover:border-edge-strong focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring) max-md:hidden dark:border-white/12 dark:bg-surface-raised dark:shadow-none dark:hover:border-white/20"
                        aria-haspopup="dialog"
                        onClick={() => search()}
                    >
                        <FilledIcon name="search-fill" size={14} className="text-fg-muted" />
                        <span className="min-w-0 flex-1 truncate text-[13px]/5 tracking-[-0.005em] text-fg-muted transition-colors group-hover:text-fg-tertiary">{trans('Search pages and workspaces…')}</span>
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
                            aria-label={trans('Search')}
                            aria-haspopup="dialog"
                            onClick={() => search()}
                        >
                            <FilledIcon name="search-fill" />
                        </button>
                        <AccountMenu display="avatar" side="bottom" align="end" />
                    </div>
                </header>

                <div className="relative z-10 flex min-h-0 flex-1 px-2 pb-2 max-lg:p-0">
                    <main
                        id="main"
                        className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[12px] border-[0.5px] border-edge-panel bg-surface-main shadow-panel max-lg:rounded-none max-lg:border-x-0 max-lg:border-b-0"
                    >
                        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
                    </main>
                </div>

                <Suspense fallback={null}>
                    <CommandPalette open={searching} onOpenChange={setSearching} />
                </Suspense>
                <NotchToaster />
            </div>
        );
    }

    return (
        <div className="ds-root flex h-dvh flex-col overflow-hidden bg-(--ds-frame) font-ui text-(--ds-text) antialiased">
            <a
                href="#main"
                className="sr-only z-50 rounded-[6px] bg-(--ds-hover) px-3 py-1.5 text-xs focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:outline-2 focus:outline-(--ds-ring)"
            >
                {' ' + trans('Skip to content') + ' '}
            </a>

            <header className="flex h-14 shrink-0 items-center gap-2 px-4 sm:px-5">
                <a href={page.props.appUrl} className={cn('flex min-w-0 items-center gap-2.25 rounded-md', focusRing)}>
                    <img src="/images/landing/serveros-logo.svg" alt="" className="size-4.5 shrink-0 object-contain invert dark:invert-0" />
                    <span className="text-[15px]/4.5 font-semibold tracking-[-0.01em]">{' ' + trans('ServerOS') + ' '}</span>
                </a>

                <button
                    type="button"
                    className={cn(
                        'ml-auto flex size-10 cursor-pointer items-center justify-center rounded-[10px] text-(--ds-text-secondary) hover:bg-(--ds-hover) hover:text-(--ds-text) sm:h-9 sm:w-56 sm:justify-start sm:gap-2 sm:border sm:border-(--ds-border-strong) sm:bg-(--ds-panel) sm:px-3 sm:text-[13px]/4 sm:text-(--ds-text-faint) sm:hover:bg-(--ds-panel)',
                        focusRing,
                    )}
                    aria-haspopup="dialog"
                    aria-label={trans('Search (⌘K)')}
                    onClick={() => search()}
                >
                    <Search className="size-4 shrink-0 sm:size-3.5 sm:text-(--ds-text-muted)" strokeWidth={1.6} />
                    <span className="hidden sm:inline">{trans('Search')}</span>
                    <kbd className="ml-auto hidden rounded-[5px] border border-(--ds-border-hover) px-1.25 py-px font-ui text-[11px]/3.5 text-(--ds-text-muted) sm:inline" aria-hidden="true">
                        ⌘K
                    </kbd>
                </button>

                <AccountMenu display="avatar" side="bottom" align="end" />
            </header>

            <div className="flex min-h-0 grow px-2 pb-2">
                <main id="main" className="min-w-0 grow overflow-hidden rounded-[10px] bg-(--ds-panel)" style={{ boxShadow: panelShadow }}>
                    <div className="h-full overflow-y-auto overscroll-contain">{children}</div>
                </main>
            </div>

            <Suspense fallback={null}>
                <CommandPalette open={searching} onOpenChange={setSearching} />
            </Suspense>
            <NotchToaster />
        </div>
    );
}
