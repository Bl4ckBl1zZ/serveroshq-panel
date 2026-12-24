/** resources/js/components/workspace/shell/groupedNav.ts */
import type { ComponentType } from 'react';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import type { ReiconName } from '@/ui/components/icons/reicons';
import { useSettingsNav } from '@/ui/components/workspace/settingsNav';
import { useWorkspaceNav } from '@/ui/components/workspace/workspaceNav';
import type { WorkspaceNavItem } from '@/ui/components/workspace/workspaceNav';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import type { RouteDefinition } from '@/ui/lib/wayfinder';
import { onWorkspace as onWorkspaceRoute, workspacePath } from '@/ui/lib/workspaceRoute';
import fixes from '@/ui/routes/workspace/fixes';
import logs from '@/ui/routes/workspace/logs';

// The new dashboard's sidebar. The pages people use every day are always in view: Home and
// Projects, then servers, deploys and what's watching them. Under them, Integrations and one
// Settings row: everything set up once (members, domains, keys) has its own menu on the
// settings pages, so the sidebar stays short. It's the one sidebar on every page, so Settings
// doesn't swap it for another. It builds on the classic sidebar's list (workspaceNav.ts) and the
// settings list (settingsNav.ts), so extensions, the setup guide's count and the page that's on
// its way light up the same way everywhere.
//
// Upstream's rows for the marketplace and the audit evidence aren't here: this panel has neither
// page. Its groups also carry a `collapsible` flag that is false for every one of them; left out.

// Wayfinder's Method includes 'query', which onWorkspace's type leaves out; these routes are GETs.
const onWorkspace = (route: RouteDefinition) => onWorkspaceRoute(route as RouteDefinition<'get'>);

export type NavLeaf = {
    key: string;
    label: string;
    icon: FilledIconName | ComponentType<{ className?: string; size?: number | string; strokeWidth?: number | string }>;
    /** The filled Reicon the new sidebar draws, when the row has one. */
    reicon?: ReiconName;
    href: string;
    current: boolean;
    external?: boolean;
    badge?: number | null;
    /** Shows a "New" badge until the person first opens it. */
    fresh?: boolean;
};

export type NavGroupKey = 'servers' | 'deploy' | 'observe';

export type NavGroup = {
    key: NavGroupKey;
    label: string;
    items: NavLeaf[];
};

export type GroupedNav = {
    top: NavLeaf[];
    groups: NavGroup[];
    /** Integrations and Settings, under the groups. Settings' own pages have their own menu. */
    more: NavLeaf[];
    setup: NavLeaf | null;
    help: NavLeaf | null;
};

/** One set of filled icons (Reicon) for every row, by the row's key. */
const REICONS: Record<string, ReiconName> = {
    home: 'home',
    settings: 'setting',
    projects: 'folder',
    machines: 'server',
    services: 'layers',
    updates: 'refresh',
    backups: 'archive',
    cloud: 'cloud',
    deployments: 'rocket',
    workflows: 'hierarchy',
    code: 'code',
    agents: 'magic-star',
    monitors: 'activity',
    logs: 'document-text',
    activity: 'history',
    fixes: 'magicpen',
    integrations: 'puzzle',
    partners: 'handshake',
    setup: 'task-square',
    help: 'lifebuoy',
    'workspace/Billing': 'card',
    'workspace/settings/General': 'setting',
    'workspace/settings/Members': 'people',
    'workspace/settings/Domains': 'global',
    'workspace/settings/StatusPage': 'radio',
    'workspace/settings/Theme': 'palette',
    'workspace/settings/MachinePolicies': 'shield-check',
    'workspace/settings/Tags': 'tag',
    'workspace/settings/LogStorage': 'database',
    'workspace/settings/Api': 'terminal-square',
    'workspace/settings/Mcp': 'sparkles',
    'workspace/settings/GitHubApp': 'branch-up',
    'workspace/settings/License': 'key',
    'workspace/settings/Profile': 'user',
    'workspace/settings/Appearance': 'moon',
    'workspace/settings/Security': 'lock',
};

/** The Reicon for a row or settings page, by its key, for lists outside the sidebar (the command palette). */
export function navReicon(key: string): ReiconName | undefined {
    return REICONS[key];
}

const lined = (leaf: NavLeaf): NavLeaf => ({ ...leaf, reicon: REICONS[leaf.key] });

const CHILD_ICONS: Record<string, FilledIconName> = {
    services: 'layers-fill',
    updates: 'update-fill',
    backups: 'archive',
    code: 'code-fill',
    agents: 'sparkles',
};

// The classic sidebar's own entries; anything else in its list came from an extension.
const BUILT_IN = new Set([
    'home',
    'projects',
    'machines',
    'monitors',
    'workflows',
    'activity',
    'integrations',
    'setup',
    'developers',
    'help',
    'settings',
    'logs',
    'fixes',
    'members',
    'billing',
]);

const leaf = (item: WorkspaceNavItem): NavLeaf => ({
    key: item.key,
    label: item.label,
    icon: item.icon,
    href: item.href,
    current: item.current,
    external: item.external,
    badge: item.badge,
});

const present = (list: (NavLeaf | null | undefined)[]): NavLeaf[] => list.filter((entry): entry is NavLeaf => !!entry);

/** The new dashboard's sidebar (Vue returned a computed ref; this is the value). */
export function useGroupedNav(): GroupedNav {
    const items = useWorkspaceNav();
    const settingsGroups = useSettingsNav();
    const page = usePage<{ workspace?: { slug: string } }>();

    const slug = page.props.workspace?.slug;
    const component = page.component;
    // The search on the list of workspaces asks too, and there is no workspace there.
    if (!slug) return { top: [], groups: [], more: [], setup: null, help: null };

    const byKey = new Map(items.map((item) => [item.key, item]));

    const own = (key: string): NavLeaf | null => {
        const found = byKey.get(key);

        return found ? leaf(found) : null;
    };
    const child = (parent: string, key: string): NavLeaf | null => {
        const found = byKey.get(parent)?.children?.find((entry) => entry.key === key);

        return found
            ? {
                  key: found.key,
                  label: found.label,
                  icon: CHILD_ICONS[found.key] ?? 'file-fill',
                  href: found.href,
                  current: found.current,
              }
            : null;
    };

    // Pages the classic sidebar folds into another entry get a row of their own here.
    const monitors = own('monitors');
    if (monitors) {
        monitors.current = component === 'workspace/Monitors' || component === 'workspace/MonitorShow';
    }
    const activity = own('activity');
    if (activity) {
        activity.current = component === 'workspace/Activity';
    }
    const logsLeaf: NavLeaf = {
        key: 'logs',
        label: trans('Logs'),
        icon: 'file-fill',
        href: onWorkspace(logs.index(slug)).url,
        current: component === 'workspace/Logs',
    };
    const fixesLeaf: NavLeaf = {
        key: 'fixes',
        label: trans('Fixes'),
        icon: 'sparkle-fill',
        href: onWorkspace(fixes.index(slug)).url,
        current: component === 'workspace/Fixes',
    };
    const deploymentsLeaf: NavLeaf = {
        key: 'deployments',
        label: trans('Deployments'),
        icon: 'upload-fill',
        href: workspacePath('/deployments'),
        current: component === 'workspace/Deployments',
    };

    // Every settings page, extensions' included; your own (Profile, Appearance, Security)
    // apart, as the account menu has them.
    const settingsPages = settingsGroups.flatMap((group) => group.items.map((item) => ({ href: item.href, current: item.current, account: group.key === 'account' })));

    // Extensions' own pages: server pages (Cloud) go with the machines, workspace pages
    // (Partners) into Settings, anything else sits at the top with Home and Projects.
    const servers = (byKey.get('machines')?.children ?? []).filter((entry) => !['services', 'updates', 'backups'].includes(entry.key)).map((entry) => child('machines', entry.key));
    const extensions = items.filter((item) => !BUILT_IN.has(item.key));

    // "Code" reads like source code; it's your setup written as files.
    const code = child('developers', 'code');

    const groups: NavGroup[] = [
        {
            key: 'servers',
            label: trans('Servers'),
            items: present([own('machines'), child('machines', 'services'), child('machines', 'updates'), child('machines', 'backups'), ...servers]),
        },
        {
            key: 'deploy',
            label: trans('Deploy'),
            items: present([deploymentsLeaf, own('workflows'), code ? { ...code, label: trans('Config as code') } : null, child('developers', 'agents')]),
        },
        {
            key: 'observe',
            label: trans('Observe'),
            items: present([monitors, logsLeaf, activity, fixesLeaf]),
        },
    ];

    const setup = own('setup');
    const help = own('help');

    return {
        top: present([own('home'), own('projects'), ...extensions.filter((item) => item.section === 'menu').map(leaf)]).map(lined),
        groups: groups.filter((group) => group.items.length > 0).map((group) => ({ ...group, items: group.items.map(lined) })),
        more: present([
            own('integrations'),
            ...extensions.filter((item) => item.section === 'other').map(leaf),
            {
                key: 'settings',
                label: trans('Settings'),
                icon: 'settings-fill',
                href: settingsPages.find((entry) => !entry.account)?.href ?? own('settings')?.href ?? '',
                current: settingsPages.some((entry) => entry.current),
            },
        ]).map(lined),
        setup: setup && byKey.get('setup')?.section !== 'hidden' ? lined(setup) : null,
        help: help ? lined(help) : null,
    };
}
