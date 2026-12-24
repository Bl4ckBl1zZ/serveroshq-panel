'use client';

/** resources/js/components/workspace/shell/AppHeader.vue */
import { Menu, Search } from 'lucide-react';
import type { HTMLAttributes } from 'react';
import DashBreadcrumb from '@/ui/components/dash/DashBreadcrumb';
import WorkspaceMenu from '@/ui/components/workspace/WorkspaceMenu';
import { useAutoCrumbs } from '@/ui/components/workspace/shell/useAutoCrumbs';
import { useCommandPalette } from '@/ui/composables/useCommandPalette';
import { useDashShell } from '@/ui/composables/useDashShell';
import { trans } from '@/ui/lib/i18n';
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
            {/* The phone layout's page name and way back go here (AppHeader.vue's data-test="mobile-header"), in place of the breadcrumb. */}
            <nav aria-label={trans('Breadcrumb')} className="flex min-w-0 items-center gap-2.5 overflow-hidden">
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
