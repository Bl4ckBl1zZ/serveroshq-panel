/** resources/js/composables/useUpgradeLink.ts */
import { usePage } from '@/ui/lib/inertia';
import type { SharedProps } from '@/ui/types';

export type UpgradeLink = { href: string; label: string };

/** The workspace's upgrade link, or null (Vue returned a computed ref; this is the value). */
export function useUpgradeLink(): UpgradeLink | null {
    const page = usePage<SharedProps>();

    return page.props.upgrade ?? null;
}
