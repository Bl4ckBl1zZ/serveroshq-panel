/** Whether src/app/layout.tsx puts `dash-new` on `<html>`: the page is a workspace's and its reader is on the new dashboard. */
export function wearsNewDashboard(page: { component?: string; props: Record<string, unknown> } | null | undefined): boolean {
    const user = (page?.props.auth as { user?: { dashboard_design?: string | null } | null } | undefined)?.user;

    return (page?.component ?? '').startsWith('workspace/') && user?.dashboard_design === 'new';
}
