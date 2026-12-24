/** resources/js/components/workspace/shell/SidebarSubItem.vue */
import treeLast from '@/ui/components/dash/assets/tree-last.svg';
import treeMiddle from '@/ui/components/dash/assets/tree-middle.svg';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

export default function SidebarSubItem({ label, href, current = false, last = false }: { label: string; href: string; current?: boolean; last?: boolean }) {
    return (
        <Link
            href={href}
            prefetch
            cacheFor={['15s', '60s']}
            className={cn(
                'group/sub relative flex h-[30px] w-full shrink-0 items-center pr-2.5 pl-[39px] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)',
                current ? 'rounded-[6px] bg-surface-raised' : 'rounded-[8px] hover:bg-surface-hover',
            )}
            aria-current={current ? 'page' : undefined}
        >
            <span className="pointer-events-none absolute top-[-10px] left-0 flex size-10 text-(--dash-tree)" aria-hidden="true" dangerouslySetInnerHTML={{ __html: last ? treeLast : treeMiddle }} />
            <span className={cn('truncate text-[13px]/5 tracking-[-0.005em]', current ? 'text-fg-primary' : 'text-fg-secondary transition-colors group-hover/sub:text-fg-primary')}>{label}</span>
        </Link>
    );
}
