'use client';

/** resources/js/layouts/AuthLayout.vue: pages pass title/description/terms as layout props. */
import type { ReactNode } from 'react';
import AuthPanelLayout from './auth/AuthPanelLayout';

type Props = { title?: string; description?: string; terms?: boolean; children?: ReactNode; [prop: string]: unknown };

export default function AuthLayout({ title = '', description = '', terms = false, children }: Props) {
    return (
        <AuthPanelLayout title={title} description={description} terms={terms}>
            {children}
        </AuthPanelLayout>
    );
}
