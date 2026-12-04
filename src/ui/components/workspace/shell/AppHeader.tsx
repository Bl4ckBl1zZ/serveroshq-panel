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
    onMenu?: () => void;
};

export default function AppHeader({ menu = true, onMenu, className, ...attrs }: Props) {
    const shell = useDashShell();
    const auto = useAutoCrumbs();
    const palette = useCommandPalette();

    const crumbs = shell.crumbs ?? auto;

    return (
        <header {...attrs} className={cn('flex h-14 shrink-0 items-center gap-2.5 border-b-[0.5px] border-edge bg-surface-main pr-4 pl-5 font-ui max-lg:pl-3', className)}>
            {menu ? (
                <button type="button" className={cn('-ml-1 lg:hidden', iconButton)} aria-label={trans('Open navigation')} onClick={() => onMenu?.()}>
                    <Menu className="size-[18px]" strokeWidth={1.6} />
                </button>
            ) : null}
            <nav aria-label={trans('Breadcrumb')} className="flex min-w-0 items-center gap-2.5 overflow-hidden">
                <WorkspaceMenu variant="crumb" className="shrink-0" />
                <DashBreadcrumb crumbs={crumbs} className="max-sm:hidden" />
            </nav>
            <div id="dash-header-meta" className="flex min-w-0 items-center gap-2 empty:hidden max-md:hidden" />
            <span className="min-w-0 flex-1" />
            <div
                id="dash-header-actions"
                className="flex shrink-0 items-center gap-2 empty:hidden max-sm:min-w-0 max-sm:shrink max-sm:[scrollbar-width:none] max-sm:overflow-x-auto"
            />
            <button type="button" className={cn('md:hidden', iconButton)} aria-label={trans('Search')} aria-haspopup="dialog" onClick={() => palette.show()}>
                <Search className="size-4" strokeWidth={1.6} />
            </button>
        </header>
    );
}
