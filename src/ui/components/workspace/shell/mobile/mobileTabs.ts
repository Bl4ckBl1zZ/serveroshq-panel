/** resources/js/components/workspace/shell/mobile/mobileTabs.ts */
import type { ReiconName } from '@/ui/components/icons/reicons';
import { useGroupedNav } from '@/ui/components/workspace/shell/groupedNav';
import type { GroupedNav, NavGroupKey, NavLeaf } from '@/ui/components/workspace/shell/groupedNav';
import { trans } from '@/ui/lib/i18n';

export type MobileTab = {
    key: string;
    label: string;
    reicon: ReiconName;
    /** Null for More, which opens the rest of the sidebar in a sheet. */
    href: string | null;
    current: boolean;
};

/** The pages that have a tab of their own. Everything else is under More. */
export const TAB_KEYS = ['home', 'machines', 'deployments', 'activity'];

// The phone layout's tab bar: the four pages people open most, then More for the rest. It reads
// the new sidebar's list (groupedNav.ts), so a page lights up its tab the way it lights up its row:
// a machine, its services, updates and backups light Machines; workflows and agents light Deploys.
export function mobileTabs(nav: GroupedNav): MobileTab[] {
    const leaves: NavLeaf[] = [...nav.top, ...nav.groups.flatMap((group) => group.items), ...nav.more];
    const group = (key: NavGroupKey): boolean => nav.groups.find((entry) => entry.key === key)?.items.some((item) => item.current) ?? false;

    const tabs: MobileTab[] = [];
    const add = (key: string, reicon: ReiconName, current: (found: NavLeaf) => boolean): void => {
        const found = leaves.find((entry) => entry.key === key);
        if (found) {
            tabs.push({ key, label: found.label, reicon, href: found.href, current: current(found) });
        }
    };

    add('home', 'home', (found) => found.current);
    add('machines', 'server', () => group('servers'));
    add('deployments', 'rocket', () => group('deploy'));
    add('activity', 'history', (found) => found.current);

    tabs.push({
        key: 'more',
        label: trans('More'),
        reicon: 'grid',
        href: null,
        current: !tabs.some((tab) => tab.current),
    });

    return tabs;
}

export function useMobileTabs(): MobileTab[] {
    return mobileTabs(useGroupedNav());
}
