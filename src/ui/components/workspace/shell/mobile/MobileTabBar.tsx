'use client';

/** resources/js/components/workspace/shell/mobile/MobileTabBar.vue */
import ReIcon from '@/ui/components/icons/ReIcon';
import { useMobileTabs } from '@/ui/components/workspace/shell/mobile/mobileTabs';
import type { MobileTab } from '@/ui/components/workspace/shell/mobile/mobileTabs';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

// The phone layout's tab bar, under 768px. It sits under the page rather than over it, so
// nothing scrolls behind it, and it pads itself clear of the home indicator.

const tabClass =
    'flex h-14 min-w-0 cursor-pointer flex-col items-center justify-center gap-[5px] transition-colors duration-150 select-none focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-(--ds-ring) active:opacity-60 [-webkit-tap-highlight-color:transparent]';

function TabContent({ tab }: { tab: MobileTab }) {
    return (
        <>
            <ReIcon name={tab.reicon} size={22} />
            <span className="max-w-full truncate px-1 text-[10.5px]/3 font-medium tracking-[-0.005em]">{tab.label}</span>
        </>
    );
}

export default function MobileTabBar({ moreOpen = false, onMore }: { moreOpen?: boolean; onMore?: () => void }) {
    const tabs = useMobileTabs();

    return (
        <nav
            className="relative z-20 shrink-0 border-t-[0.5px] border-edge bg-surface-main/90 pb-[env(safe-area-inset-bottom)] font-ui backdrop-blur-xl md:hidden"
            aria-label={trans('Workspace')}
            data-test="mobile-tabbar"
        >
            <ul className="grid grid-cols-5">
                {tabs.map((tab) => (
                    <li key={tab.key} className="min-w-0">
                        {tab.href ? (
                            <Link href={tab.href} prefetch className={cn(tabClass, tab.current ? 'text-fg-primary' : 'text-fg-muted')} aria-current={tab.current ? 'page' : undefined}>
                                <TabContent tab={tab} />
                            </Link>
                        ) : (
                            <button
                                type="button"
                                className={cn('w-full', tabClass, tab.current || moreOpen ? 'text-fg-primary' : 'text-fg-muted')}
                                aria-haspopup="dialog"
                                aria-expanded={moreOpen}
                                onClick={() => onMore?.()}
                            >
                                <TabContent tab={tab} />
                            </button>
                        )}
                    </li>
                ))}
            </ul>
        </nav>
    );
}
