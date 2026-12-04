'use client';

/** resources/js/layouts/AppLayout.vue */
import type { ReactNode } from 'react';
import type { BreadcrumbItem } from '@/ui/types';
import AppSidebarLayout from './app/AppSidebarLayout';

export default function AppLayout({ breadcrumbs = [], children }: { breadcrumbs?: BreadcrumbItem[]; children?: ReactNode; [prop: string]: unknown }) {
    return <AppSidebarLayout breadcrumbs={breadcrumbs}>{children}</AppSidebarLayout>;
}
