'use client';

/** resources/js/components/workspace/shell/AppHeader.vue */
import { ChevronLeft, Menu, Search } from 'lucide-react';
import type { HTMLAttributes } from 'react';
import DashBreadcrumb from '@/ui/components/dash/DashBreadcrumb';
import WorkspaceMenu from '@/ui/components/workspace/WorkspaceMenu';
import { useAutoCrumbs } from '@/ui/components/workspace/shell/useAutoCrumbs';
import { useCommandPalette } from '@/ui/composables/useCommandPalette';
import { useDashShell } from '@/ui/composables/useDashShell';
import { useMobileLayout } from '@/ui/composables/useMobileLayout';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

const iconButton =
    'flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] text-fg-tertiary transition-colors hover:bg-surface-hover hover:text-fg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

type Props = Omit<HTMLAttributes<HTMLElement>, 'children'> & {
    menu?: boolean;
    /** At the top of the new dashboard's panel: the top bar has the workspace, menu and search. */
    inPanel?: boolean;
    onMenu?: () => void;
};

export default function AppHeader({ menu = true, inPanel = false, onMenu, className, ...attrs }: Props) {
    const shell = useDashShell();
    const auto = useAutoCrumbs();
    const palette = useCommandPalette();

    const crumbs = shell.crumbs ?? auto;

    // The phone layout, under 768px: the page's name with a way back to the page above it, as a
    // phone app's header has, in place of the breadcrumb trail.
    const phone = useMobileLayout();
    const title = crumbs.at(-1)?.label ?? '';
    const back = crumbs.slice(0, -1).findLast((crumb) => !!crumb.href);
    const phoneHeader = phone && inPanel && !!title;

    return (
        <header {...attrs} className={cn(
                'flex shrink-0 items-center gap-2.5 border-b-[0.5px] border-edge bg-surface-main pr-4 font-ui',
                inPanel ? 'h-12 pl-5 max-lg:pl-4 max-sm:h-auto max-sm:min-h-12 max-sm:flex-wrap max-sm:gap-y-2 max-sm:py-2' : 'h-14 pl-5 max-lg:pl-3',
                className,
            )}
        >
            {menu && !inPanel ? (
                <button type="button" className={cn('-ml-1 lg:hidden', iconButton)} aria-label={trans('Open navigation')} onClick={() => onMenu?.()}>
                    <Menu className="size-[18px]" strokeWidth={1.6} />
                </button>
            ) : null}
            {phoneHeader ? (
                <div className="-ml-2 flex min-w-0 items-center gap-0.5 md:hidden" data-test="mobile-header">
                    {back?.href ? (
                        <Link
                            href={back.href}
                            className="flex size-9 shrink-0 items-center justify-center rounded-full text-fg-secondary transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring) active:bg-surface-hover"
                            aria-label={trans('Back to :page', { page: back.label })}
                        >
                            <ChevronLeft className="size-5" strokeWidth={1.9} />
                        </Link>
                    ) : null}
                    <span className={cn('min-w-0 truncate font-semibold tracking-[-0.02em] text-fg-primary', back?.href ? 'text-[17px]/6' : 'pl-2 text-[21px]/7')}>{title}</span>
                </div>
            ) : null}
            <nav aria-label={trans('Breadcrumb')} className={cn('flex min-w-0 items-center gap-2.5 overflow-hidden', phoneHeader && 'max-md:hidden')}>
                {!inPanel ? <WorkspaceMenu variant="crumb" className="shrink-0" /> : null}
                <DashBreadcrumb crumbs={crumbs} leading={!inPanel} className={cn(!inPanel && 'max-sm:hidden')} />
            </nav>
            <div id="dash-header-meta" className="flex min-w-0 items-center gap-2 empty:hidden max-md:hidden" />
            <span className="min-w-0 flex-1" />
            <div
                id="dash-header-actions"
                className="flex shrink-0 items-center gap-2 empty:hidden max-sm:min-w-0 max-sm:shrink max-sm:flex-wrap"
            />
            {!inPanel ? (
                <button type="button" className={cn('md:hidden', iconButton)} aria-label={trans('Search')} aria-haspopup="dialog" onClick={() => palette.show()}>
                    <Search className="size-4" strokeWidth={1.6} />
                </button>
            ) : null}
        </header>
    );
}
