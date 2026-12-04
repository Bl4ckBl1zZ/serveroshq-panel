/** resources/js/components/integrations/OperationSteps.vue */
import { Check, X } from 'lucide-react';
import DashButton from '@/ui/components/dash/DashButton';
import type { Operation } from '@/ui/components/integrations/integrations';
import { trans } from '@/ui/lib/i18n';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';

type Props = {
    operation: Pick<Operation, 'steps' | 'state' | 'error'> & Partial<Pick<Operation, 'note' | 'command'>>;
};

export default function OperationSteps({ operation }: Props) {
    async function copy(): Promise<void> {
        try {
            await navigator.clipboard.writeText(operation.command ?? '');
            toast.success(trans('Install command copied'));
        } catch {
            toast.error(trans('Could not copy. Select the command and copy it manually.'));
        }
    }

    return (
        <div className="flex flex-col gap-2.5">
            <ol className="flex flex-col gap-2" aria-label={trans('Progress')}>
                {operation.steps.map((step) => (
                    <li key={step.key} className="flex items-center gap-2.5 text-[13px]/5">
                        <span
                            className={cn(
                                'flex size-[18px] shrink-0 items-center justify-center rounded-full border-[0.5px]',
                                step.state === 'done' && 'border-[rgba(62,196,109,0.3)] bg-[rgba(62,196,109,0.14)] text-status-live',
                                step.state === 'failed' && 'border-[rgba(240,105,90,0.3)] bg-[rgba(240,105,90,0.14)] text-status-down',
                                (step.state === 'current' || step.state === 'todo') && 'border-edge-strong bg-surface-badge',
                            )}
                            aria-hidden="true"
                        >
                            {step.state === 'done' ? (
                                <Check size={11} strokeWidth={2} />
                            ) : step.state === 'failed' ? (
                                <X size={11} strokeWidth={2} />
                            ) : step.state === 'current' ? (
                                <svg viewBox="0 0 16 16" className="size-3 animate-spin motion-reduce:animate-none">
                                    <path d="M8 1.5a6.5 6.5 0 0 1 6.5 6.5" fill="none" stroke="#3d63ff" strokeWidth="2.2" strokeLinecap="round" />
                                </svg>
                            ) : null}
                        </span>
                        <span className={step.state === 'todo' ? 'text-fg-muted' : step.state === 'failed' ? 'text-status-down' : 'text-fg-primary'}>
                            {step.label}
                        </span>
                        {step.state === 'current' ? <span className="sr-only">{trans('In progress')}</span> : null}
                    </li>
                ))}
            </ol>
            {operation.note && operation.state !== 'failed' ? (
                <p className="text-[12.5px]/[18px] text-fg-tertiary" role="status">
                    {operation.note}
                </p>
            ) : null}
            {operation.command ? (
                <div className="flex flex-col items-start gap-2">
                    <pre className="max-h-40 w-full overflow-auto rounded-[8px] border-[0.5px] border-edge-field bg-surface-field px-3 py-2.5 font-ui-mono text-[12px]/[18px] break-all whitespace-pre-wrap text-fg-secondary shadow-field">
                        {operation.command}
                    </pre>
                    <DashButton size="sm" icon="copy" label={trans('Copy command')} onClick={copy} />
                </div>
            ) : null}
            {operation.state === 'failed' && operation.error ? (
                <p
                    className="rounded-[8px] border-[0.5px] border-[rgba(240,105,90,0.25)] bg-[rgba(240,105,90,0.07)] px-3 py-2 text-[12px]/[18px] text-fg-secondary"
                    role="alert"
                >
                    {operation.error}
                </p>
            ) : null}
        </div>
    );
}
