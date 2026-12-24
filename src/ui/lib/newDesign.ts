/**
 * Whether the page's first paint is in the new dashboard's colours (`dash-new` on <html>): a
 * workspace's pages and the list of workspaces when the account is on the new design, and the admin
 * always, since it has no classic frame. Pulse is a page of its own, without the admin's layout.
 */
export function startsOnNewDesign(component: string, auth: unknown): boolean {
    if (component.startsWith('admin/')) return component !== 'admin/Pulse';
    if (!/^workspaces?\//.test(component)) return false;

    return (auth as { user?: { dashboard_design?: string | null } | null } | undefined)?.user?.dashboard_design === 'new';
}
