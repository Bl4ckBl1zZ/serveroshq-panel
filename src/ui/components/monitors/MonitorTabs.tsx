/** resources/js/components/monitors/MonitorTabs.vue */
import type { MouseEvent } from 'react';
import DashTab from '@/ui/components/dash/DashTab';
import DashTabs from '@/ui/components/dash/DashTabs';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import monitorsRoutes from '@/ui/routes/workspace/monitors';
import settingsRoutes from '@/ui/routes/workspace/settings';

export type MonitorTab = 'monitors' | 'incidents';

export default function MonitorTabs({ active, local = false, onSelect }: { active: MonitorTab; local?: boolean; onSelect?: (tab: 'monitors' | 'incidents') => void }) {
    const page = usePage<{ workspace: { slug: string } }>();
    const slug = page.props.workspace.slug;

    const monitorsHref = onWorkspace(monitorsRoutes.index(slug)).url;
    const incidentsHref = onWorkspace(monitorsRoutes.index(slug, { query: { tab: 'incidents' } })).url;
    const statusPageHref = onWorkspace(settingsRoutes.statusPage(slug)).url;

    function pick(tab: 'monitors' | 'incidents', event: MouseEvent<Element>): void {
        if (!local) return;
        event.preventDefault();
        onSelect?.(tab);
    }

    return (
        <DashTabs>
            <DashTab label={trans('Monitors')} icon="monitors-fill" active={active === 'monitors'} href={local ? undefined : monitorsHref} onClick={(e) => pick('monitors', e)} />
            <DashTab label={trans('Incidents')} icon="activity-fill" active={active === 'incidents'} href={local ? undefined : incidentsHref} onClick={(e) => pick('incidents', e)} />
            <DashTab label={trans('Status page')} icon="globe-fill" href={statusPageHref} />
        </DashTabs>
    );
}
