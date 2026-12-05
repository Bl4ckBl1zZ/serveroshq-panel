/** resources/js/components/machines/StaleServicesNote.vue */
import AppButton from '@/ui/components/workspace/AppButton';
import { trans } from '@/ui/lib/i18n';
import { SolarRotateCw as RotateCw } from '@/ui/lib/solarIcons';

export type Restarts = {
    services: {
        unit: string;
        processes: number;
        files: string[];
        disruptive: boolean;
    }[];
    systemd: boolean;
    reboot: { kind: string; detail: string }[];
    later: string[];
    kernel: string | null;
    newestKernel: string | null;
};

const name = (unit: string) => unit.replace(/\.service$/, '');

export default function StaleServicesNote({ restarts, busy = false, onRestart }: { restarts: Restarts; busy?: boolean; onRestart?: () => void }) {
    const safe = restarts.services.filter((s) => !s.disruptive).map((s) => s.unit);
    const disruptive = restarts.services.filter((s) => s.disruptive).map((s) => s.unit);
    const names = [...safe.map(name), ...(restarts.systemd ? ['systemd'] : [])];
    const count = names.length;
    const kernel = restarts.reboot.find((r) => r.kind === 'kernel');
    const otherReasons = restarts.reboot.filter((r) => r.kind !== 'kernel');

    if (!(count || disruptive.length || restarts.later.length || restarts.reboot.length)) return null;

    return (
        <div className="flex flex-col gap-2 rounded-[10px] border border-(--ds-border) px-3.5 py-3 text-[13px]/5">
            {count ? (
                <>
                    <p className="font-medium">
                        {count === 1
                            ? trans('1 service still runs the old files')
                            : trans(':count services still run the old files', {
                                  count: String(count),
                              })}
                    </p>
                    <p className="text-(--ds-text-secondary)">{names.join(', ')}</p>
                    <p className="text-(--ds-text-muted)">
                        {restarts.reboot.length
                            ? trans('Restarting them applies the update to them. Each one is down for a moment.')
                            : trans('Restarting them applies the update, no reboot needed. Each one is down for a moment.')}
                    </p>
                </>
            ) : null}
            {disruptive.length ? (
                <p className="text-(--ds-text-muted)">
                    {disruptive.length === 1
                        ? trans('Left out: :name, since restarting it restarts every container or VM it runs.', { name: name(disruptive[0]) })
                        : trans('Left out: :names, since restarting them restarts every container or VM they run.', { names: disruptive.map(name).join(', ') })}{' '}
                    {trans('Restart those yourself when it suits.')}
                </p>
            ) : null}
            {restarts.later.length ? (
                <p className="text-(--ds-text-muted)">
                    {trans(
                        'These can’t be restarted safely and catch up the next time the machine restarts: :names. That alone is no reason to restart it.',
                        { names: restarts.later.map(name).join(', ') },
                    )}
                </p>
            ) : null}
            {kernel ? (
                <p className="text-(--ds-amber)">
                    {trans('A newer kernel is installed (:newest). Only restarting the machine starts it.', {
                        newest: restarts.newestKernel ?? kernel.detail,
                    })}
                </p>
            ) : null}
            {otherReasons.map((reason) => (
                <p key={reason.kind} className="text-(--ds-amber)">
                    {trans('Only restarting the machine finishes this: :detail', {
                        detail: reason.detail,
                    })}
                </p>
            ))}
            {count ? (
                <div className="flex justify-end">
                    <AppButton size="sm" variant="primary" disabled={busy} onClick={() => onRestart?.()}>
                        <RotateCw className="size-3.5 opacity-70" strokeWidth={1.75} />
                        {count === 1
                            ? trans('Restart it')
                            : trans('Restart :count services', {
                                  count: String(count),
                              })}
                    </AppButton>
                </div>
            ) : null}
        </div>
    );
}
