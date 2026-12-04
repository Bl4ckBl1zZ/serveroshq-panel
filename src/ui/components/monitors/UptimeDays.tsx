/** resources/js/components/monitors/UptimeDays.vue */
import { useState } from 'react';
import DashTray from '@/ui/components/dash/DashTray';
import { percent, spelled } from '@/ui/components/monitors/monitors';
import type { MonitorDay, OutageTone } from '@/ui/components/monitors/monitors';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

const tones: Record<OutageTone, string> = {
    none: 'bg-[#ececec] dark:bg-[#242424]',
    up: 'bg-[#d4d4d4] dark:bg-[#424242]',
    short: 'bg-[#f5a833]',
    long: 'bg-status-down',
    ongoing: 'bg-status-down',
};

function dateOf(day: string): string {
    return new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export default function UptimeDays({ days, uptime }: { days: MonitorDay[]; uptime: number | null }) {
    const [hovered, setHovered] = useState<number | null>(null);

    const detail = (() => {
        if (hovered === null || !days[hovered]) {
            return uptime === null ? trans('No checks yet') : trans(':value up', { value: percent(uptime) });
        }
        const day = days[hovered];
        const parts = [dateOf(day.day)];
        parts.push(day.percent === null ? trans('no checks') : trans(':value up', { value: percent(day.percent) }));
        if (day.down > 0) {
            parts.push(trans('down :time', { time: spelled(day.down) }));
        }

        return parts.join(' · ');
    })();

    return (
        <DashTray
            icon="activity-fill"
            title={trans('Last 90 days')}
            actions={
                <span className="truncate text-right text-[13px]/5 tracking-[-0.005em] text-fg-muted tabular-nums" aria-live="polite">
                    {detail}
                </span>
            }
        >
            <div className="flex flex-col gap-2 px-4 pt-3 pb-3">
                <div className="flex h-7 gap-0.5" role="img" aria-label={trans('Uptime by day over the last 90 days, :value up', { value: percent(uptime) })} onMouseLeave={() => setHovered(null)}>
                    {days.map((day, i) => (
                        <span
                            key={day.day}
                            className={cn('min-w-0 flex-1 rounded-[2px]', tones[day.tone], i < days.length - 30 && 'max-sm:hidden', hovered === i && 'brightness-125')}
                            onMouseEnter={() => setHovered(i)}
                        />
                    ))}
                </div>
                <div className="flex gap-2 text-[11px]/[14px] text-fg-faint" aria-hidden="true">
                    <span className="min-w-0 flex-1 max-sm:hidden">{trans('90 days ago')}</span>
                    <span className="min-w-0 flex-1 sm:hidden">{trans('30 days ago')}</span>
                    <span className="shrink-0">{trans('Today')}</span>
                </div>
            </div>
        </DashTray>
    );
}
