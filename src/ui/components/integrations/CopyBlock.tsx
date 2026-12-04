/** resources/js/components/integrations/CopyBlock.vue */
import DashButton from '@/ui/components/dash/DashButton';
import { trans } from '@/ui/lib/i18n';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';

export default function CopyBlock({ text, label = '', wrap = false }: { text: string; label?: string; wrap?: boolean }) {
    async function copy(): Promise<void> {
        try {
            await navigator.clipboard.writeText(text);
            toast.success(trans('Copied.'));
        } catch {
            toast.error(trans('Couldn’t copy. Select it and copy it yourself.'));
        }
    }

    return (
        <div className="relative min-w-0 rounded-[8px] border-[0.5px] border-edge-field bg-surface-field">
            <pre
                className={cn(
                    'max-h-[260px] overflow-auto py-2.5 pr-11 pl-3 font-ui-mono text-[12px]/[19px] text-fg-primary select-all',
                    wrap ? 'break-all whitespace-pre-wrap' : 'whitespace-pre',
                )}
            >
                {text}
            </pre>
            <div className="absolute top-1.5 right-1.5">
                <DashButton size="sm" icon="copy" aria-label={label || trans('Copy')} title={label || trans('Copy')} onClick={() => void copy()} />
            </div>
        </div>
    );
}
