'use client';

/** resources/js/components/workspace/shell/mobile/MobileMoreSheet.vue */
import { ChevronRight } from 'lucide-react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import ReIcon from '@/ui/components/icons/ReIcon';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/ui/components/ui/sheet';
import { useGroupedNav } from '@/ui/components/workspace/shell/groupedNav';
import type { NavLeaf } from '@/ui/components/workspace/shell/groupedNav';
import { TAB_KEYS } from '@/ui/components/workspace/shell/mobile/mobileTabs';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

// More, in the phone layout: the rest of the new sidebar, grouped the way the sidebar groups it,
// leaving out the pages that already have a tab.

type Section = { key: string; label: string | null; items: NavLeaf[] };

const keep = (items: NavLeaf[]): NavLeaf[] => items.filter((leaf) => !TAB_KEYS.includes(leaf.key));

const rowClass =
    'flex min-h-12 w-full items-center gap-3 px-4 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring) active:bg-surface-hover [-webkit-tap-highlight-color:transparent]';

function MoreRow({ leaf, onChose }: { leaf: NavLeaf; onChose: () => void }) {
    const Icon = leaf.icon;
    const common = {
        href: leaf.href,
        className: rowClass,
        'aria-current': leaf.current ? ('page' as const) : undefined,
        onClick: onChose,
    };
    const content = (
        <>
            <span className={cn('flex size-[18px] shrink-0 items-center justify-center', leaf.current ? 'text-fg-primary' : 'text-fg-muted')}>
                {leaf.reicon ? <ReIcon name={leaf.reicon} size={18} /> : typeof Icon === 'string' ? <FilledIcon name={Icon} size={18} /> : <Icon className="size-[18px]" strokeWidth={1.7} />}
            </span>
            <span className={cn('min-w-0 flex-1 truncate text-[15px]/5 tracking-[-0.01em]', leaf.current && 'font-medium')}>{leaf.label}</span>
            {leaf.badge ? <span className="rounded-full bg-surface-badge px-2 font-ui-mono text-[12px]/5 text-fg-secondary">{leaf.badge}</span> : null}
            <ChevronRight className="size-4 shrink-0 text-fg-faint" strokeWidth={1.8} aria-hidden="true" />
        </>
    );

    return leaf.external ? (
        <a target="_blank" rel="noopener" {...common}>
            {content}
        </a>
    ) : (
        <Link {...common}>{content}</Link>
    );
}

export default function MobileMoreSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
    const nav = useGroupedNav();

    const sections: Section[] = [
        { key: 'top', label: null, items: keep(nav.top) },
        ...nav.groups.map((group) => ({ key: group.key, label: group.label, items: keep(group.items) })),
        { key: 'more', label: null, items: keep([...nav.more, nav.setup, nav.help].filter((leaf): leaf is NavLeaf => !!leaf)) },
    ].filter((section) => section.items.length > 0);

    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            <SheetContent
                side="bottom"
                className="max-h-[88dvh] gap-0 overflow-y-auto overscroll-contain rounded-t-[16px] border-edge bg-surface-ground p-0 pb-[calc(env(safe-area-inset-bottom)+16px)] font-ui text-fg-primary data-[state=open]:duration-300 md:hidden [&>button]:hidden"
                data-test="mobile-more"
            >
                <div className="sticky top-0 z-10 flex justify-center bg-surface-ground pt-2.5 pb-1" aria-hidden="true">
                    <span className="h-[5px] w-9 rounded-full bg-edge-strong" />
                </div>
                <SheetTitle className="px-5 pt-2 pb-1 text-[20px]/7 font-semibold tracking-[-0.02em]">{trans('More')}</SheetTitle>
                <SheetDescription className="sr-only">{trans('Every page in this workspace')}</SheetDescription>

                {sections.map((section) => (
                    <section key={section.key} className="px-3 pt-4" aria-label={section.label ?? undefined}>
                        {section.label ? <h3 className="px-2 pb-2 text-[13px]/4 font-medium text-fg-muted">{section.label}</h3> : null}
                        <ul className="divide-y-[0.5px] divide-edge-row overflow-hidden rounded-[12px] border-[0.5px] border-edge-card bg-surface-card">
                            {section.items.map((leaf) => (
                                <li key={leaf.key}>
                                    <MoreRow leaf={leaf} onChose={() => onOpenChange(false)} />
                                </li>
                            ))}
                        </ul>
                    </section>
                ))}
            </SheetContent>
        </Sheet>
    );
}
