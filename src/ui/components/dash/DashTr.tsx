import type { ComponentProps } from 'react';
import { cn } from '@/ui/lib/utils';

export default function DashTr({
    selected = false,
    clickable = false,
    className,
    children,
    ...rest
}: ComponentProps<'tr'> & {
    selected?: boolean;
    clickable?: boolean;
}) {
    return (
        <tr
            {...rest}
            className={cn('group/row transition-colors duration-100 hover:bg-surface-hover', selected && 'bg-surface-hover', clickable && 'cursor-pointer', className)}
            aria-selected={selected || undefined}
        >
            {children}
        </tr>
    );
}
