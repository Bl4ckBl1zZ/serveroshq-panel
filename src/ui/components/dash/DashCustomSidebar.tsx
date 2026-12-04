'use client';

/** resources/js/components/dash/DashCustomSidebar.vue: the page's own sidebar, in the shell's #dash-sidebar-custom. */
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDashPortalTarget, useRegisterDashShell } from '@/ui/composables/useDashShell';

export default function DashCustomSidebar({ children }: { children?: ReactNode }) {
    useRegisterDashShell({ sidebar: 'custom' });

    const target = useDashPortalTarget('dash-sidebar-custom');

    return target ? createPortal(children, target) : null;
}
