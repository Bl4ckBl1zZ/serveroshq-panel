/**
 * resources/js/app.ts pickLayout(): the persistent layouts a page gets, chosen
 * by its component name, inside ViewingAsFrame. Inertia keeps a layout mounted
 * while pages that share it change, as in the Vue app.
 */
import type { ComponentType } from 'react';
import AccountLayout from './AccountLayout';
import AdminLayout from './AdminLayout';
import AppLayout from './AppLayout';
import AuthLayout from './AuthLayout';
import SettingsLayout from './settings/Layout';
import ViewingAsFrame from './ViewingAsFrame';
import WorkspaceLayout from './WorkspaceLayout';
import WorkspaceSettingsLayout from './workspace/WorkspaceSettingsLayout';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Layout = ComponentType<any>;

function isSettingsItem(name: string, props: Record<string, unknown>): boolean {
    const extensions = props.extensions as { settings?: { component: string }[] } | null | undefined;
    return (extensions?.settings ?? []).some((item) => item.component === name);
}

export function pickLayout(name: string, props: Record<string, unknown>): Layout | Layout[] | null {
    switch (true) {
        case name.startsWith('errors/'):
        case name.startsWith('status/'):
        case name.startsWith('themes/'):
        case name.startsWith('survey/'):
        case name.startsWith('welcome/'):
        case name.startsWith('install/'):
            return null;
        case name.startsWith('admin/'):
            return AdminLayout;
        case name.startsWith('auth/'):
            return AuthLayout;
        case name.startsWith('settings/'):
            return [AppLayout, SettingsLayout];
        case name.startsWith('workspace/settings/'):
        case name.startsWith('workspace/') && isSettingsItem(name, props):
            return [WorkspaceLayout, WorkspaceSettingsLayout];
        case name.startsWith('workspace/'):
            return WorkspaceLayout;
        case name.startsWith('workspaces/'):
            return AccountLayout;
        default:
            return AppLayout;
    }
}

/** createInertiaApp's `layout` option. */
export function defaultLayout(name: string, page: { props?: Record<string, unknown> }): Layout[] | null {
    const layout = pickLayout(name, page?.props ?? {});
    return layout === null ? null : [ViewingAsFrame, ...(Array.isArray(layout) ? layout : [layout])];
}
