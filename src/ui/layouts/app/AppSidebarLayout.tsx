'use client';

/** resources/js/layouts/app/AppSidebarLayout.vue */
import type { ReactNode } from 'react';
import AppContent from '@/ui/components/AppContent';
import AppShell from '@/ui/components/AppShell';
import AppSidebar from '@/ui/components/AppSidebar';
import AppSidebarHeader from '@/ui/components/AppSidebarHeader';
import NotchToaster from '@/ui/components/workspace/NotchToaster';
import type { BreadcrumbItem } from '@/ui/types';

export default function AppSidebarLayout({ breadcrumbs = [], children }: { breadcrumbs?: BreadcrumbItem[]; children?: ReactNode }) {
    return (
        <AppShell variant="sidebar">
            <AppSidebar />
            <AppContent variant="sidebar" className="min-w-0 overflow-x-clip">
                <AppSidebarHeader breadcrumbs={breadcrumbs} />
                {children}
            </AppContent>
            <NotchToaster />
        </AppShell>
    );
}
