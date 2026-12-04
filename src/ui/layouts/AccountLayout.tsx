'use client';

/* eslint-disable @next/next/no-img-element -- the ServerOS mark, as in the Vue layout */
/** resources/js/layouts/AccountLayout.vue */
import { Search } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import type { ReactNode } from 'react';
import AccountMenu from '@/ui/components/workspace/AccountMenu';
import NotchToaster from '@/ui/components/workspace/NotchToaster';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { panelShadow } from '@/ui/lib/workspacePanel';
import type { SharedProps } from '@/ui/types';

const CommandPalette = lazy(() => import('@/ui/components/workspace/CommandPalette'));

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

export default function AccountLayout({ children }: { children?: ReactNode; [prop: string]: unknown }) {
    const page = usePage<SharedProps>();
    const [searching, setSearching] = useState(false);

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
                    onClick={() => setSearching(true)}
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
