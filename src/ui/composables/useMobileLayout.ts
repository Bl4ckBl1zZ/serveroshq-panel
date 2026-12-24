/** resources/js/composables/useMobileLayout.ts */
import { useDashboardDesign } from '@/ui/composables/useDashboardDesign';
import { useSharedPage } from '@/ui/lib/inertia';

/**
 * Whether the new dashboard's phone layout is on for this person (SERVEROS_MOBILE). Its parts
 * still only show below 768px, by CSS, so a wide window keeps the sidebar.
 */
export function useMobileLayout(): boolean {
    const page = useSharedPage();
    const { isNew } = useDashboardDesign();

    return isNew && page.props.mobileLayout === true;
}
