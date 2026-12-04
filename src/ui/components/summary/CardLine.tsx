/** resources/js/components/summary/CardLine.vue */
import { Check, CircleMinus, CircleX } from 'lucide-react';
import { createElement } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import SpinnerArc from '@/ui/components/summary/SpinnerArc';
import { cn } from '@/ui/lib/utils';

export type CardLineState = 'running' | 'done' | 'failed' | 'skipped' | 'waiting';

export default function CardLine({ state, label, value, as = 'div' }: { state: CardLineState; label: string; value?: string | null; as?: string }) {
    return createElement(
        as,
        { className: 'flex h-5 min-w-0 items-center gap-2.5' },
        state === 'running' ? (
            <SpinnerArc />
        ) : state === 'done' ? (
            <Check className="size-4 shrink-0 text-status-live" strokeWidth={2.1} aria-hidden="true" />
        ) : state === 'failed' ? (
            <CircleX className="size-4 shrink-0 text-status-down" strokeWidth={2.1} aria-hidden="true" />
        ) : state === 'skipped' ? (
            <CircleMinus className="size-4 shrink-0 text-fg-muted" strokeWidth={2.1} aria-hidden="true" />
        ) : (
            <FilledIcon name="activity-fill" className="text-fg-tertiary" />
        ),
        <span className={cn('min-w-0 flex-1 truncate text-[13px]/5 tracking-[-0.005em]', state === 'running' ? 'text-fg-tertiary' : 'text-fg-secondary')}>{label}</span>,
        value ? <span className={cn('shrink-0 font-ui-mono text-[12px]/4 whitespace-nowrap', state === 'failed' ? 'text-status-down' : 'text-fg-tertiary')}>{value}</span> : null,
    );
}
