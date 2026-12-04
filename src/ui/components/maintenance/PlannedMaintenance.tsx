/** resources/js/components/maintenance/PlannedMaintenance.vue */
import type { PlannedMaintenance as PlannedWindow } from '@/ui/components/machines/machines';
import { maintenanceWhen, startsIn } from '@/ui/components/status/status';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { SolarClock as Clock } from '@/ui/lib/solarIcons';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import maintenanceRoutes from '@/ui/routes/workspace/machines/maintenance';

type Props = {
    machineId: number;
    windows: PlannedWindow[];
    canManage: boolean;
};

export default function PlannedMaintenance({ machineId, windows, canManage }: Props) {
    const page = usePage<{ workspace: { slug: string } }>();

    const doing: Record<PlannedWindow['action'], string> = {
        none: '',
        reboot: trans('ServerOS restarts it'),
        updates: trans('ServerOS installs updates'),
    };

    const phase: Record<NonNullable<PlannedWindow['phase']>, string> = {
        updating: trans('Installing updates…'),
        rebooting: trans('Restarting, waiting for it to come back…'),
        back: trans('Back'),
    };

    function cancel(window: PlannedWindow): void {
        if (window.state === 'active' && !confirm(trans('End this maintenance now? Alerts come back on straight away.'))) return;
        router.delete(
            onWorkspace(
                maintenanceRoutes.cancel({
                    workspace: page.props.workspace.slug,
                    machine: machineId,
                    window: window.id,
                }),
            ).url,
            {
                preserveScroll: true,
            },
        );
    }

    return (
        <>
            {windows.map((window) => (
                <div key={window.id} className="ds-tile flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 text-[13px]/5 shadow-[inset_3px_0_0_var(--ds-blue)]" role="status">
                    <Clock className="size-4 shrink-0 text-(--ds-blue)" strokeWidth={1.75} />
                    {/* Relative and local times: the server's rendering may differ from the browser's. */}
                    <span className="font-medium" suppressHydrationWarning>
                        {window.state === 'active'
                            ? trans('Planned maintenance under way')
                            : trans('Maintenance planned :when', {
                                  when: startsIn(window.startsAt),
                              })}
                    </span>
                    <span className="text-(--ds-text-secondary)" suppressHydrationWarning>
                        {maintenanceWhen(window.startsAt, window.endsAt)}
                    </span>
                    {window.reason ? <span className="text-(--ds-text-secondary)">{window.reason}</span> : null}
                    <span className="text-(--ds-text-muted)">
                        {[window.state === 'active' && window.phase ? phase[window.phase] : doing[window.action], window.public ? trans('On the status page') : trans('Not on the status page'), window.outcome].filter(Boolean).join(' · ')}
                    </span>
                    {canManage ? (
                        <button type="button" className="ml-auto cursor-pointer font-medium text-(--ds-blue) hover:underline hover:underline-offset-4" onClick={() => cancel(window)}>
                            {window.state === 'active' ? trans('End now') : trans('Call off')}
                        </button>
                    ) : null}
                </div>
            ))}
        </>
    );
}
