'use client';

/** resources/js/components/workspace/shell/PaneledSidebar.vue */
import { useEffect, useRef } from 'react';
import { useGroupedNav } from '@/ui/components/workspace/shell/groupedNav';
import PaneledNavRow from '@/ui/components/workspace/shell/PaneledNavRow';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { warmPages } from '@/ui/lib/warmPages';

export default function PaneledSidebar({ collapsed = false, className }: { collapsed?: boolean; className?: string }) {
    const page = usePage();
    const nav = useGroupedNav();
    const list = useRef<HTMLDivElement>(null);

    // Keep the page you're on in view when the list is longer than the window.
    useEffect(() => {
        list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
    }, [page.component]);

    // Open the pages people go to most, quietly, so the first click on each is instant.
    const main = useRef<string[]>([]);
    useEffect(() => {
        main.current = [...nav.top, ...nav.groups.flatMap((group) => group.items)].filter((leaf) => !leaf.external).map((leaf) => leaf.href);
    });
    useEffect(() => warmPages(main.current), []);

    return (
        <nav className={cn('flex h-full flex-col font-ui text-fg-primary', className)} aria-label={trans('Workspace')}>
            <div ref={list} className={cn('flex min-h-0 grow [scrollbar-width:none] flex-col overflow-x-hidden overflow-y-auto pt-1 pb-4', collapsed ? 'items-center px-3' : 'px-3')}>
                <div className="flex w-full flex-col gap-px">
                    {nav.top.map((leaf) => (
                        <PaneledNavRow key={leaf.key} leaf={leaf} collapsed={collapsed} className={cn(collapsed && 'mx-auto w-8!')} />
                    ))}
                </div>

                {nav.groups.map((group) => (
                    <section key={group.key} className="flex w-full flex-col" aria-label={group.label}>
                        {collapsed ? (
                            <div className="mx-auto my-2.5 h-[0.5px] w-5 shrink-0 bg-edge-strong" aria-hidden="true" />
                        ) : (
                            <h3 className="mt-4 mb-0.5 flex h-7 items-center px-2.5 text-[12px]/4 font-medium text-fg-muted">{group.label}</h3>
                        )}
                        <div className="flex min-h-0 flex-col gap-px overflow-hidden">
                            {group.items.map((leaf) => (
                                <PaneledNavRow key={leaf.key} leaf={leaf} collapsed={collapsed} className={cn(collapsed && 'mx-auto w-8!')} />
                            ))}
                        </div>
                    </section>
                ))}

                <div className={cn('mt-5 flex w-full flex-col gap-0.5', collapsed && 'items-center')}>
                    {collapsed ? <div className="mx-auto mb-2.5 h-[0.5px] w-6 shrink-0 bg-edge-strong" aria-hidden="true" /> : null}
                    {nav.more.map((leaf) => (
                        <PaneledNavRow key={leaf.key} leaf={leaf} collapsed={collapsed} className={cn(collapsed && 'mx-auto w-9!')} />
                    ))}
                </div>
            </div>

            <div className={cn('flex shrink-0 flex-col border-t-[0.5px] border-edge-strong/70 pt-2 pb-2', collapsed && 'items-center px-3')}>
                <div className={cn('flex w-full flex-col gap-px', collapsed ? 'items-center' : 'px-3')}>
                    {nav.setup ? <PaneledNavRow leaf={nav.setup} collapsed={collapsed} className={cn(collapsed && 'w-8!')} /> : null}
                    {nav.help ? <PaneledNavRow leaf={nav.help} collapsed={collapsed} className={cn(collapsed && 'w-8!')} /> : null}
                </div>
            </div>
        </nav>
    );
}
