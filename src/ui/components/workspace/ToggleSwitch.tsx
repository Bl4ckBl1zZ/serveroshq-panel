import { cn } from '@/ui/lib/utils';

export default function ToggleSwitch({
    label,
    disabled,
    value = false,
    onValueChange,
    className,
}: {
    label: string;
    disabled?: boolean;
    value?: boolean;
    onValueChange?: (value: boolean) => void;
    className?: string;
}) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={value}
            aria-label={label}
            disabled={disabled}
            className={cn(
                'relative inline-flex h-5 w-8.5 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring) disabled:cursor-not-allowed disabled:opacity-50',
                value ? 'bg-(--ds-inverse)' : 'bg-(--ds-active) ring-1 ring-(--ds-border-hover) ring-inset',
                className,
            )}
            onClick={() => onValueChange?.(!value)}
        >
            <span
                className={cn(
                    'pointer-events-none absolute top-0.5 left-0.5 size-4 rounded-full shadow-sm transition-transform duration-200 ease-out',
                    value ? 'translate-x-3.5 bg-(--ds-inverse-text)' : 'bg-(--ds-card)',
                )}
                aria-hidden="true"
            />
        </button>
    );
}
