/** resources/js/components/machines/CpuBar.vue */
import { cn } from '@/ui/lib/utils';

const BAR_COUNT = 20;
const BRIGHT_TAIL = 3;

/** className falls through to the root, as in Vue. */
export default function CpuBar({ cpu, themed, className }: { cpu: number; themed?: boolean; className?: string }) {
    const isHot = cpu >= 80;

    let barColor: string;
    if (themed) {
        barColor =
            cpu >= 80
                ? 'bg-[color:var(--ds-chart-hot,#EF4444)] dark:bg-[color:var(--ds-chart-hot,#F87171)]'
                : cpu >= 60
                  ? 'bg-[color:var(--ds-chart-warn,#F59E0B)] dark:bg-[color:var(--ds-chart-warn,#FBBF24)]'
                  : 'bg-[color:var(--ds-chart,#3B7BFF)] dark:bg-[color:var(--ds-chart,#60A5FA)]';
    } else {
        barColor = cpu >= 80 ? 'bg-[#F87171]' : cpu >= 60 ? 'bg-[#FBBF24]' : 'bg-[#60A5FA]';
    }

    const emptyBar = themed ? 'bg-[color:var(--ds-chart-empty,#E7E7E4)] dark:bg-[color:var(--ds-chart-empty,#222222)]' : 'bg-[#2A2A28]';

    const valueClass = themed ? (isHot ? 'font-medium text-(--ds-text)' : 'text-(--ds-text-secondary)') : isHot ? 'font-medium text-[#F2F2F0]' : 'text-[#B5B3AD]';

    const filled = Math.round((cpu / 100) * BAR_COUNT);
    const bars = Array.from({ length: BAR_COUNT }, (_, index) => {
        if (index >= filled) {
            return emptyBar;
        }

        return index >= filled - BRIGHT_TAIL ? barColor : `${barColor} opacity-55`;
    });

    return (
        <div className={cn('flex min-w-0 items-center gap-2.5', className)}>
            <div className="flex min-w-0 items-center gap-[1.5px] overflow-hidden" aria-hidden="true">
                {bars.map((bar, index) => (
                    <span key={index} className={cn('h-3 w-1 shrink-0', bar)} />
                ))}
            </div>
            <span className={cn('w-8.5 shrink-0 text-right font-ui-mono text-xs/4', valueClass)}>{cpu}%</span>
        </div>
    );
}
