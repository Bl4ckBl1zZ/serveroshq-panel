'use client';

/** resources/js/layouts/AuthLayout.vue: pages pass title/description as layout props. */
import type { ReactNode } from 'react';
import AuthPanelLayout from './auth/AuthPanelLayout';

export default function AuthLayout({ title = '', description = '', children }: { title?: string; description?: string; children?: ReactNode; [prop: string]: unknown }) {
    return (
        <AuthPanelLayout title={title} description={description}>
            {children}
        </AuthPanelLayout>
    );
}
