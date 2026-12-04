/** resources/js/components/AppShell.vue */
import type { ReactNode } from 'react';
import { SidebarProvider } from '@/ui/components/ui/sidebar';
import { usePage } from '@/ui/lib/inertia';
import type { AppVariant, SharedProps } from '@/ui/types';

export default function AppShell({ variant = 'sidebar', children }: { variant?: AppVariant; children?: ReactNode }) {
    // From the sidebar_state cookie (HandleInertiaRequests), so the first paint matches.
    const isOpen = usePage<SharedProps>().props.sidebarOpen;

    if (variant === 'header') {
        return <div className="flex min-h-screen w-full flex-col">{children}</div>;
    }

    return <SidebarProvider defaultOpen={isOpen}>{children}</SidebarProvider>;
}
