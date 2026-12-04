/** resources/js/components/maintenance/MaintenanceBanner.vue */
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { SolarWrench as Wrench } from '@/ui/lib/solarIcons';

type Props = {
    until: string;
    reason?: string | null;
    endUrl: string;
    canManage: boolean;
    noun?: string;
};

export default function MaintenanceBanner({ until, reason, endUrl, canManage, noun }: Props) {
    const time = new Date(until).toLocaleString(undefined, {
        weekday: new Date(until).toDateString() === new Date().toDateString() ? undefined : 'short',
        hour: '2-digit',
        minute: '2-digit',
    });

    function end(): void {
        router.delete(endUrl, { preserveScroll: true });
    }

    return (
        <div className="ds-tile flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 text-[13px]/5 shadow-[inset_3px_0_0_var(--ds-amber)]" role="status">
            <Wrench className="size-4 shrink-0 text-(--ds-amber)" strokeWidth={1.75} />
            {/* The time is local to the browser, so the server's rendering of it may differ. */}
            <span className="font-medium" suppressHydrationWarning>
                {trans(':value until :time', {
                    value: noun ?? trans('In maintenance'),
                    time,
                })}
            </span>
            {reason ? <span className="text-(--ds-text-secondary)">{reason}</span> : null}
            <span className="text-(--ds-text-muted)">{trans('Alerts and automatic workflows are held.')}</span>
            {canManage ? (
                <button type="button" className="ml-auto cursor-pointer font-medium text-(--ds-blue) hover:underline hover:underline-offset-4" onClick={end}>
                    {' ' + trans('End now') + ' '}
                </button>
            ) : null}
        </div>
    );
}
