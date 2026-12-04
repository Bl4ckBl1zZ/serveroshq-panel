/** resources/js/components/machines/PolicySends.vue */
import { trans } from '@/ui/lib/i18n';
import { policySends } from '@/ui/lib/machinePolicies';
import type { PolicySettings } from '@/ui/lib/machinePolicies';
import { SolarLock as Lock } from '@/ui/lib/solarIcons';

export default function PolicySends({ settings, heading }: { settings: PolicySettings; heading?: string | null }) {
    const lists = policySends(settings);
    const lines = [...lists.sent.map((item) => ({ ...item, sent: true })), ...lists.kept.map((item) => ({ ...item, sent: false }))];

    return (
        <div className="ds-tile ds-tile-rows flex flex-col">
            {heading ? <div className="ds-tile-row px-4 py-2.5 text-[13.5px]/5 font-medium">{heading}</div> : null}
            {lines.map((line) => (
                <div key={line.key} className="ds-tile-row flex items-center gap-4 px-4 py-2.5" title={line.sent ? trans('Sent to ServerOS') : trans('Stays on your server')}>
                    <span className="flex min-w-0 grow flex-col">
                        <span className="text-[13.5px]/5 font-medium">{line.title}</span>
                        <span className="text-[12.5px]/4.5 text-(--ds-text-muted)">{line.body}</span>
                    </span>
                    {line.sent ? (
                        <span className="flex shrink-0 items-center gap-1.5 text-[12.5px]/4 text-(--ds-text-secondary)">
                            <span className="size-1.5 rounded-full bg-(--ds-green)" aria-hidden="true" />
                            {trans('Sent')}
                        </span>
                    ) : (
                        <span className="flex shrink-0 items-center gap-1.5 text-[12.5px]/4 text-(--ds-text-muted)">
                            <Lock className="size-3" strokeWidth={2} aria-hidden="true" />
                            {trans('Stays on server')}
                        </span>
                    )}
                </div>
            ))}
        </div>
    );
}
