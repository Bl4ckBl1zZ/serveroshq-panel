/** resources/js/components/status/StatusPill.vue */
import { statusLabels, statusTone } from '@/ui/components/status/status';
import type { ComponentStatus } from '@/ui/components/status/status';
import { cn } from '@/ui/lib/utils';

export default function StatusPill({ status }: { status: ComponentStatus }) {
    return (
        <span className={cn('inline-flex shrink-0 items-center gap-1.75 text-[13px]/4 font-medium', statusTone[status].text)}>
            <span className={cn('size-1.75 rounded-full', statusTone[status].dot, status === 'down' && 'animate-pulse')} aria-hidden="true" />
            {statusLabels[status]}
        </span>
    );
}
