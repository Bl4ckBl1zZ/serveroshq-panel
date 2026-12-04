import type { ReactNode } from 'react';
import { cn } from '@/ui/lib/utils';

export default function DashTabs({ children, after, className }: { children?: ReactNode; after?: ReactNode; className?: string }) {
    return (
        <nav
            className={cn(
                'flex h-11 shrink-0 [scrollbar-width:none] items-center gap-0.5 overflow-x-auto border-b-[0.5px] border-edge-tabs pl-3.5 [&::-webkit-scrollbar]:hidden',
                className,
            )}
        >
            {children}
            {after ? <div className="flex shrink-0 items-center pl-2">{after}</div> : null}
        </nav>
    );
}
