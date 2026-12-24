'use client';

/** resources/js/components/workspace/shell/ShellTopBar.vue */
import { Menu } from 'lucide-react';
import type { HTMLAttributes } from 'react';
import serverosMark from '@/ui/components/dash/assets/serveros-mark.svg';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import ReIcon from '@/ui/components/icons/ReIcon';
import AccountMenu from '@/ui/components/workspace/AccountMenu';
import IconTip from '@/ui/components/workspace/IconTip';
import WorkspaceMenu from '@/ui/components/workspace/WorkspaceMenu';
import { useCommandPalette } from '@/ui/composables/useCommandPalette';
import { useMobileLayout } from '@/ui/composables/useMobileLayout';
import { useShellRail } from '@/ui/composables/useShellRail';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import type { SharedProps } from '@/ui/types';

// Raised buttons sit over the pixel corner, so their hover stays solid instead of a see-through tint.
const raisedButton =
    'flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] bg-surface-main text-fg-tertiary shadow-panel ring-[0.5px] ring-edge-panel transition-[color,background-color,box-shadow] hover:bg-[color-mix(in_srgb,var(--color-surface-main)_93%,var(--color-fg-primary))] hover:text-fg-primary hover:ring-edge-strong focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)';

const iconButton =
    'flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] text-fg-tertiary transition-colors hover:bg-surface-ground-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)';

type Props = Omit<HTMLAttributes<HTMLElement>, 'children' | 'onToggle'> & {
    collapsed?: boolean;
    onMenu?: () => void;
    onToggle?: () => void;
};

export default function ShellTopBar({ collapsed = false, onMenu, onToggle, className, ...attrs }: Props) {
    const page = usePage<SharedProps>();
    const palette = useCommandPalette();
    const rail = useShellRail();
    // In the phone layout the tab bar replaces the menu button, and the bar pads itself clear of the notch.
    const phone = useMobileLayout();
    const discord = page.props.brand?.discord ?? null;

    return (
        <header
            {...attrs}
            className={cn(
                'relative z-10 grid h-12 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-4 pr-2 pl-3 font-ui max-md:grid-cols-[1fr_auto]',
                phone && 'max-md:h-[calc(3rem+env(safe-area-inset-top))] max-md:pt-[env(safe-area-inset-top)]',
                className,
            )}
        >
            <div className="flex min-w-0 items-center gap-1">
                <button type="button" className={cn('lg:hidden', iconButton, phone && 'max-md:hidden')} aria-label={trans('Open navigation')} onClick={() => onMenu?.()}>
                    <Menu className="size-[18px]" strokeWidth={1.6} />
                </button>
                <button
                    type="button"
                    className={cn('max-lg:hidden', iconButton)}
                    aria-label={collapsed ? trans('Expand sidebar') : trans('Collapse sidebar')}
                    aria-expanded={!collapsed}
                    onClick={() => onToggle?.()}
                >
                    <FilledIcon name="sidebar" />
                </button>
                <a
                    href={page.props.appUrl}
                    className="flex size-8 shrink-0 items-center justify-center rounded-[8px] text-fg-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)"
                    aria-label={page.props.name}
                >
                    <span className="flex h-[18px] w-[15.93px]" aria-hidden="true" dangerouslySetInnerHTML={{ __html: serverosMark }} />
                </a>
                <span className="mr-1.5 ml-0.5 h-4 w-px shrink-0 rotate-[18deg] bg-edge-strong" aria-hidden="true" />
                <WorkspaceMenu variant="crumb" className="min-w-0" />
            </div>

            <button
                type="button"
                className="group flex h-8 w-[min(460px,38vw)] cursor-pointer items-center gap-2 rounded-[10px] border-[0.5px] border-edge-control bg-surface-main px-2.5 text-left shadow-[0_1px_2px_rgb(16_18_40/0.05)] transition-colors hover:border-edge-strong focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring) max-md:hidden dark:border-white/12 dark:bg-surface-raised dark:shadow-none dark:hover:border-white/20"
                aria-haspopup="dialog"
                data-test="topbar-search"
                onClick={() => palette.show()}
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
                <button type="button" className={cn('mr-1 md:hidden', raisedButton)} aria-label={trans('Search')} aria-haspopup="dialog" onClick={() => palette.show()}>
                    <FilledIcon name="search-fill" />
                </button>
                {discord ? (
                    <IconTip label={trans('Join the Discord')}>
                        <a href={discord} target="_blank" rel="noopener" className={cn('mr-1 max-sm:hidden', raisedButton)} aria-label={trans('Join the Discord')}>
                            <BrandLogo name="discord" size={16} className="pointer-events-none" />
                        </a>
                    </IconTip>
                ) : null}
                {rail.hidden ? (
                    <IconTip label={trans('Show the side bar')}>
                        <button type="button" className={cn('mr-1 max-lg:hidden', raisedButton)} aria-label={trans('Show the side bar')} onClick={() => rail.toggle()}>
                            <ReIcon name="sidebar-right" size={16} />
                        </button>
                    </IconTip>
                ) : null}
                <AccountMenu display="avatar" side="bottom" align="end" />
            </div>
        </header>
    );
}
