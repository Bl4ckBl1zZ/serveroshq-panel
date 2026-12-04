'use client';

/** resources/js/layouts/app/AppHeaderLayout.vue */
import type { ReactNode } from 'react';
import AppContent from '@/ui/components/AppContent';
import AppHeader from '@/ui/components/AppHeader';
import AppShell from '@/ui/components/AppShell';
import NotchToaster from '@/ui/components/workspace/NotchToaster';
import type { BreadcrumbItem } from '@/ui/types';

export default function AppHeaderLayout({ breadcrumbs = [], children }: { breadcrumbs?: BreadcrumbItem[]; children?: ReactNode }) {
    return (
        <AppShell variant="header">
            <AppHeader breadcrumbs={breadcrumbs} />
            <AppContent variant="header">{children}</AppContent>
            <NotchToaster />
        </AppShell>
    );
}
