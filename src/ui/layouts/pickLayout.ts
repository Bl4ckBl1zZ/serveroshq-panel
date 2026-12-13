/**
 * resources/js/app.ts pickLayout(): the persistent layouts a page gets, chosen
 * by its component name, inside ViewingAsFrame. Inertia keeps a layout mounted
 * while pages that share it change, as in the Vue app.
 */
import { createElement, use, type ComponentType } from 'react';

const AccountLayout = layout(() => import('./AccountLayout'));
const AdminLayout = layout(() => import('./AdminLayout'));
const AppLayout = layout(() => import('./AppLayout'));
const AuthLayout = layout(() => import('./AuthLayout'));
const SettingsLayout = layout(() => import('./settings/Layout'));
const ViewingAsFrame = layout(() => import('./ViewingAsFrame'));
const WorkspaceLayout = layout(() => import('./WorkspaceLayout'));
const WorkspaceSettingsLayout = layout(() => import('./workspace/WorkspaceSettingsLayout'));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Component = ComponentType<any>;
type Layout = ReturnType<typeof layout>;

/** Keep the wrapper mounted between visits. A rejected chunk can be requested again. */
function layout(load: () => Promise<{ default: Component }>) {
    let ready: Component | undefined;
    let pending: Promise<Component> | undefined;
    function preload() {
        return pending ??= load().then((module) => {
            ready = module.default;
            return ready;
        }, (error) => {
            pending = undefined;
            throw error;
        });
    }
    function PersistentLayout(props: Record<string, unknown>) {
        return createElement(ready ?? use(preload()), props);
    }
    return Object.assign(PersistentLayout, { preload });
}

function isSettingsItem(name: string, props: Record<string, unknown>): boolean {
    const extensions = props.extensions as { settings?: { component: string }[] } | null | undefined;
    return (extensions?.settings ?? []).some((item) => item.component === name);
}

export function pickLayout(name: string, props: Record<string, unknown>): Layout | Layout[] | null {
    switch (true) {
        // These pages supply their own layout. They must load without either shell.
        case name === 'admin/Pulse':
        case name === 'workspace/SlackLink':
        case name === 'workspace/SshAccessApproval':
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
