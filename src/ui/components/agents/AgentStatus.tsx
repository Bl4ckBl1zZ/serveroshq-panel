/** resources/js/components/agents/AgentStatus.vue */
import { cn } from '@/ui/lib/utils';
import { toneDot } from './agentTasks';
import type { Tone } from './agentTasks';

export default function AgentStatus({ label, tone, busy, className }: { label: string; tone: Tone; busy?: boolean; className?: string }) {
    return (
        <span className={cn('inline-flex min-w-0 items-center gap-1.5', className)}>
            <span className="relative flex size-1.5 shrink-0" aria-hidden="true">
                {busy ? <span className={cn('absolute inset-0 animate-ping rounded-full opacity-60 motion-reduce:hidden', toneDot[tone])} /> : null}
                <span className={cn('relative size-1.5 rounded-full', toneDot[tone])} />
            </span>
            <span className="truncate">{label}</span>
        </span>
    );
}
