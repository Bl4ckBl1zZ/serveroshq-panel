/** resources/js/components/workspace/PlanBadge.vue */
import { cn } from '@/ui/lib/utils';
import { planBadge, planBadgeTones } from '@/ui/lib/workspacePlan';
import type { WorkspaceBilling } from '@/ui/types';

type Props = {
    billing: WorkspaceBilling;
    shape?: 'compact' | 'large';
    className?: string;
};

export default function PlanBadge({ billing, shape = 'compact', className }: Props) {
    const badge = planBadge(billing);

    return (
        <span
            className={cn(
                'inline-flex shrink-0 items-center rounded-[4px] border font-body font-medium tracking-[0.08em] whitespace-nowrap uppercase',
                planBadgeTones[badge.tone],
                shape === 'compact' ? 'px-1.5 py-0.5 text-[10px]/3' : 'px-2 py-0.75 text-[11px]/3.5',
                className,
            )}
        >
            {badge.label}
        </span>
    );
}
