import { Check, Minus } from 'lucide-react';
import { cn } from '@/ui/lib/utils';

export default function DashCheckbox({
    value = false,
    onValueChange,
    indeterminate = false,
    label,
    className,
    disabled,
}: {
    value?: boolean;
    onValueChange?: (value: boolean) => void;
    indeterminate?: boolean;
    label?: string;
    className?: string;
    /** Falls through to the button, as in Vue. */
    disabled?: boolean;
}) {
    return (
        <button
            type="button"
            role="checkbox"
            aria-checked={indeterminate ? 'mixed' : value}
            aria-label={label}
            disabled={disabled}
            className={cn(
                'group/check flex size-[15px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border-[0.5px] transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)',
                value || indeterminate
                    ? 'border-transparent bg-(--dash-blue-to) text-(--dash-blue-text)'
                    : 'border-edge-checkbox bg-surface-checkbox group-hover/row:border-edge-checkbox-hover hover:border-edge-checkbox-hover',
                className,
            )}
            onClick={(event) => {
                event.stopPropagation();
                onValueChange?.(!value);
            }}
        >
            {indeterminate ? <Minus className="size-2.5" strokeWidth={3} /> : value ? <Check className="size-2.5" strokeWidth={3} /> : null}
        </button>
    );
}
