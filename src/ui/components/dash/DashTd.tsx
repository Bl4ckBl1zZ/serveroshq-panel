import type { ReactNode } from 'react';
import { cn } from '@/ui/lib/utils';

export default function DashTd({
    first = false,
    height = 44,
    lead,
    children,
    className,
}: {
    first?: boolean;
    height?: number;
    lead?: ReactNode;
    children?: ReactNode;
    className?: string;
}) {
    return (
        <td className={cn('border-r-[0.5px] border-b-[0.5px] border-r-edge-cell border-b-edge p-0 align-middle', className)}>
            <div
                className={cn('flex min-w-0 items-center pr-3 text-[13px]/5 whitespace-nowrap text-fg-secondary', first ? 'gap-3 pl-5' : 'gap-2 pl-3.5')}
                style={{ height: `${height}px` }}
            >
                {lead}
                {children}
            </div>
        </td>
    );
}
