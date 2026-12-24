import type { ReactNode } from 'react';
import { useTableLabels } from '@/ui/lib/tableLabels';
import { cn } from '@/ui/lib/utils';

export default function DashTable({ head, children, className }: { head?: ReactNode; children?: ReactNode; className?: string }) {
    const table = useTableLabels();

    return (
        <div className={cn('dash-table min-w-0 overflow-x-auto', className)}>
            <table ref={table} className="w-full min-w-max border-separate border-spacing-0 text-left font-ui">
                {head ? (
                    <thead>
                        <tr>{head}</tr>
                    </thead>
                ) : null}
                <tbody>{children}</tbody>
            </table>
        </div>
    );
}
