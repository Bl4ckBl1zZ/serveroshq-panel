import type { ReactNode } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { cn } from '@/ui/lib/utils';

export default function DashTh({
    icon,
    width,
    first = false,
    fill = false,
    lead,
    trail,
    children,
    className,
}: {
    icon?: FilledIconName;
    width?: number;
    first?: boolean;
    fill?: boolean;
    lead?: ReactNode;
    trail?: ReactNode;
    children?: ReactNode;
    className?: string;
}) {
    return (
        <th
            scope="col"
            className={cn('h-10 border-r-[0.5px] border-b-[0.5px] border-r-edge-cell border-b-edge p-0 align-middle font-normal', className)}
            style={width && !fill ? { width: `${width}px`, minWidth: `${width}px` } : undefined}
        >
            <div className={cn('flex h-10 items-center pr-3', first ? 'gap-3 pl-5' : 'gap-2 pl-3.5')}>
                {lead}
                {icon ? <FilledIcon name={icon} className="text-fg-muted" /> : null}
                <span className="truncate text-[13px]/5 font-medium tracking-[-0.01em] whitespace-nowrap text-fg-secondary">{children}</span>
                {trail ? <span className="ml-auto flex items-center">{trail}</span> : null}
            </div>
        </th>
    );
}
