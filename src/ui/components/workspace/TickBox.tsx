import { cn } from '@/ui/lib/utils';

export default function TickBox({
    value = false,
    onValueChange,
    disabled,
    className,
    'aria-label': ariaLabel,
}: {
    value?: boolean;
    onValueChange?: (value: boolean) => void;
    disabled?: boolean;
    className?: string;
    /** The checkbox's accessible name. */
    'aria-label'?: string;
}) {
    return (
        <span className={cn('relative inline-flex size-4 shrink-0', className)}>
            <input
                type="checkbox"
                aria-label={ariaLabel}
                checked={value}
                onChange={(event) => onValueChange?.(event.target.checked)}
                disabled={disabled}
                className="peer absolute inset-0 size-full cursor-pointer appearance-none rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring) disabled:cursor-not-allowed"
            />
            <span
                className={cn(
                    'pointer-events-none flex size-4 items-center justify-center rounded-sm transition-colors duration-150',
                    value ? 'bg-(--ds-inverse)' : 'border-[1.5px] border-(--ds-border-hover) peer-hover:border-(--ds-border-focus)',
                )}
                aria-hidden="true"
            >
                {value ? (
                    <svg width="10" height="10" viewBox="0 0 10 10">
                        <path
                            className="mi-draw stroke-(--ds-inverse-text)"
                            pathLength="1"
                            d="M2 5.2L4.2 7.2L8 3"
                            fill="none"
                            strokeWidth="1.6"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                    </svg>
                ) : null}
            </span>
        </span>
    );
}
