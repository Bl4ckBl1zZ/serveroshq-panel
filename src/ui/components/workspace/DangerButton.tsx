/** resources/js/components/workspace/DangerButton.vue */
import { useState } from 'react';
import type { ButtonHTMLAttributes, MouseEvent } from 'react';
import { appButtonClasses } from '@/ui/lib/appButton';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
    label: string;
    busyLabel?: string;
    processing?: boolean;
    disabled?: boolean;
    error?: string | null;
};

export default function DangerButton({ label, busyLabel, processing = false, disabled = false, error = null, className, onClick, onAnimationEnd, ...attrs }: Props) {
    const busy = busyLabel ?? trans('Deleting…');
    const [shaking, setShaking] = useState(false);

    useWatch(error, (message) => {
        if (!message) {
            return;
        }

        setShaking(false);
        requestAnimationFrame(() => setShaking(true));
    });

    return (
        <button
            type="submit"
            {...attrs}
            className={cn(
                'danger-button group/danger relative overflow-hidden',
                appButtonClasses(
                    'primary',
                    'sm',
                    'border-(--ds-red)/50 bg-[#B42318] hover:border-(--ds-red) hover:bg-[#C8321F] active:scale-[0.97] motion-reduce:active:scale-100',
                ),
                {
                    'danger-button--busy': processing,
                    'danger-button--shake': shaking,
                },
                className,
            )}
            disabled={disabled}
            aria-disabled={processing || undefined}
            aria-busy={processing || undefined}
            onAnimationEnd={(e) => {
                setShaking(false);
                onAnimationEnd?.(e);
            }}
            onClick={(e: MouseEvent<HTMLButtonElement>) => {
                if (processing) {
                    e.preventDefault();
                }
                onClick?.(e);
            }}
        >
            <span className="danger-button__sweep pointer-events-none absolute inset-0" aria-hidden="true" />

            <span className="relative flex items-center gap-1.5">
                <svg
                    viewBox="0 0 24 24"
                    className="size-3.5 shrink-0 overflow-visible"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                >
                    <g className="danger-button__lid">
                        <path d="M3 6h18" />
                        <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                    </g>
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                    <path d="M10 11v6" />
                    <path d="M14 11v6" />
                </svg>

                <span className="grid">
                    <span
                        className={cn(
                            'col-start-1 row-start-1 block whitespace-nowrap transition-[opacity,filter,translate] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
                            processing ? '-translate-y-1 opacity-0 blur-[3px]' : 'translate-y-0 opacity-100 blur-none',
                        )}
                    >
                        {label}
                    </span>
                    <span
                        className={cn(
                            'col-start-1 row-start-1 flex items-center whitespace-nowrap transition-[opacity,filter,translate] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
                            processing ? 'translate-y-0 opacity-100 blur-none' : 'translate-y-1 opacity-0 blur-[3px]',
                        )}
                        aria-hidden="true"
                    >
                        {busy}
                    </span>
                </span>
            </span>
        </button>
    );
}
