/** resources/js/components/workspace/AskAiButton.vue */
import { Sparkles } from 'lucide-react';
import { useAssistant } from '@/ui/composables/useAssistant';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

export default function AskAiButton({ prompt, label }: { prompt: string; label?: string }) {
    const { askAbout, streaming } = useAssistant();

    return (
        <button
            type="button"
            className={cn('ds-raised-button flex shrink-0 cursor-pointer items-center gap-1.5 text-[13px]! disabled:cursor-default disabled:opacity-60', focusRing)}
            disabled={streaming}
            title={streaming ? trans('Ask AI is busy with your last message') : trans('Ask AI looks into it and proposes a fix for you to approve')}
            onClick={() => void askAbout(prompt)}
        >
            <Sparkles className="size-3.5 text-(--ds-blue)" strokeWidth={1.8} />
            {label ?? trans('Fix with Ask AI')}
        </button>
    );
}
