/** resources/js/components/dash/SectionLabel.vue */
import type { ReactNode } from 'react';
import { cn } from '@/ui/lib/utils';

export default function SectionLabel({ children, className }: { children?: ReactNode; className?: string }) {
    return (
        <div className={cn('flex h-7 shrink-0 items-end pb-1.5 pl-2.5', className)}>
            <span className="text-[11px]/3.5 font-medium tracking-[0.08em] whitespace-nowrap text-fg-muted uppercase">{children}</span>
        </div>
    );
}
