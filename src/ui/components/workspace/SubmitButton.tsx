/** resources/js/components/workspace/SubmitButton.vue */
import type { ButtonHTMLAttributes, MouseEvent } from 'react';
import { appButtonClasses } from '@/ui/lib/appButton';
import type { AppButtonSize } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
    label?: string;
    busyLabel?: string;
    doneLabel?: string;
    processing?: boolean;
    done?: boolean;
    disabled?: boolean;
    size?: AppButtonSize;
};

type State = 'idle' | 'busy' | 'done';

const swap = 'transition-[opacity,filter,translate] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none';

const order: State[] = ['idle', 'busy', 'done'];

export default function SubmitButton({ label, busyLabel, doneLabel, processing = false, done = false, disabled = false, size = 'sm', className, onClick, ...attrs }: Props) {
    const idleText = label ?? trans('Save changes');
    const busyText = busyLabel ?? trans('Saving…');
    const doneText = doneLabel ?? trans('Saved');

    const state: State = processing ? 'busy' : done ? 'done' : 'idle';

    function shown(which: State): string {
        if (state === which) {
            return 'translate-y-0 opacity-100 blur-none';
        }

        return order.indexOf(which) < order.indexOf(state) ? '-translate-y-1 opacity-0 blur-[3px]' : 'translate-y-1 opacity-0 blur-[3px]';
    }

    return (
        <button
            type="submit"
            {...attrs}
            className={cn('relative overflow-hidden', appButtonClasses('primary', size), className)}
            disabled={disabled}
            aria-disabled={processing || undefined}
            aria-busy={processing || undefined}
            onClick={(e: MouseEvent<HTMLButtonElement>) => {
                if (processing) {
                    e.preventDefault();
                }
                onClick?.(e);
            }}
        >
            {processing ? <span className="mi-sweep pointer-events-none absolute inset-0" aria-hidden="true" /> : null}

            <span className="relative grid items-center">
                <span className={cn('col-start-1 row-start-1', swap, shown('idle'))}>{idleText}</span>
                <span className={cn('col-start-1 row-start-1 whitespace-nowrap', swap, shown('busy'))} aria-hidden="true">
                    {busyText}
                </span>
                <span className={cn('col-start-1 row-start-1 flex items-center gap-1.5 whitespace-nowrap', swap, shown('done'))} aria-hidden="true">
                    {state === 'done' ? (
                        <svg viewBox="0 0 24 24" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                            <path className="mi-draw" pathLength="1" d="M5 12.5 10 17.5 19 7" />
                        </svg>
                    ) : null}
                    {doneText}
                </span>
            </span>
            <span className="sr-only" aria-live="polite">
                {state === 'busy' ? busyText : state === 'done' ? doneText : ''}
            </span>
        </button>
    );
}
