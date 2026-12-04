import * as React from 'react';
import { cn } from '@/ui/lib/utils';

export function Skeleton({ className, ...props }: React.ComponentProps<'div'>) {
    return <div data-slot="skeleton" className={cn('animate-pulse rounded-md bg-primary/10', className)} {...props} />;
}
