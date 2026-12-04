'use client';

/**
 * resources/js/components/dash/DashHeader.vue: the page's crumbs and header
 * slots, carried to the workspace shell. `meta` and `actions` (the Vue named
 * slots) render in the top bar's #dash-header-meta / #dash-header-actions.
 */
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDashPortalTarget, useRegisterDashShell } from '@/ui/composables/useDashShell';
import type { DashCrumb } from '@/ui/composables/useDashShell';

export default function DashHeader({ crumbs, noSidebar, meta, actions }: { crumbs?: DashCrumb[]; noSidebar?: boolean; meta?: ReactNode; actions?: ReactNode }) {
    useRegisterDashShell({
        crumbs: crumbs ?? null,
        sidebar: noSidebar ? 'none' : undefined,
    });

    const metaTarget = useDashPortalTarget('dash-header-meta');
    const actionsTarget = useDashPortalTarget('dash-header-actions');

    return (
        <>
            {meta && metaTarget ? createPortal(meta, metaTarget) : null}
            {actions && actionsTarget ? createPortal(actions, actionsTarget) : null}
        </>
    );
}
