import type { ReactNode } from 'react';
import { cn } from '@/ui/lib/utils';

export default function DashTable({ head, children, className }: { head?: ReactNode; children?: ReactNode; className?: string }) {
    return (
        <div className={cn('min-w-0 overflow-x-auto', className)}>
            <table className="w-full min-w-max border-separate border-spacing-0 text-left font-ui">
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
