/** resources/js/components/summary/StatGrid.vue */
import { cn } from '@/ui/lib/utils';

export type Stat = {
    label: string;
    value: string | number;
    unit?: string;
    title?: string;
    tone?: string;
};

export default function StatGrid({ stats, className }: { stats: [Stat, Stat, Stat, Stat]; className?: string }) {
    return (
        <dl className={cn('flex min-w-0 flex-1 flex-col', className)}>
            {[stats.slice(0, 2), stats.slice(2, 4)].map((pair, row) => (
                <div key={row} className={cn('flex', row === 0 ? 'border-b-[0.5px] border-edge-row pb-3' : 'pt-3')}>
                    {pair.map((stat, column) => (
                        <div
                            key={stat.label}
                            className={cn('flex min-w-0 flex-1 flex-col gap-0.5', column === 0 ? 'border-r-[0.5px] border-edge-row' : 'pl-3.5')}
                            title={stat.title}
                        >
                            <dt className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">{stat.label}</dt>
                            <dd className="flex items-baseline gap-1 whitespace-nowrap">
                                <span className={cn('text-[18px]/6 font-medium tracking-[-0.02em] tabular-nums', stat.tone ?? 'text-fg-primary')}>{stat.value}</span>
                                {stat.unit ? <span className="text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">{stat.unit}</span> : null}
                            </dd>
                        </div>
                    ))}
                </div>
            ))}
        </dl>
    );
}
