/** resources/js/components/AppContent.vue */
import type { ReactNode } from 'react';
import { SidebarInset } from '@/ui/components/ui/sidebar';
import { cn } from '@/ui/lib/utils';
import type { AppVariant } from '@/ui/types';

export default function AppContent({ variant = 'sidebar', className, children }: { variant?: AppVariant; className?: string; children?: ReactNode }) {
    if (variant === 'sidebar') {
        return <SidebarInset className={className}>{children}</SidebarInset>;
    }

    return <main className={cn('mx-auto flex h-full w-full max-w-7xl flex-1 flex-col gap-4 rounded-xl', className)}>{children}</main>;
}
