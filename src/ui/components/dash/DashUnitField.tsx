/** resources/js/components/dash/DashUnitField.vue */
import { useId } from 'react';
import type { CSSProperties, InputHTMLAttributes } from 'react';
import { cn } from '@/ui/lib/utils';

/**
 * A short number with its unit attached: "300 | seconds". The input is
 * sized to its value (in `ch`, so digits line up) instead of stretching, so
 * the unit always sits next to the number. className, style and title go on
 * the field (a title still shows while the input is disabled); every other
 * attribute (id, type, min, max, inputMode, disabled, aria-label) goes on
 * the input.
 */
type Value = string | number | null | undefined;

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'className' | 'style' | 'title'> & {
    /** v-model */
    value?: Value;
    onValueChange?: (value: Value) => void;
    /** v-model.number: hand back a number when the text parses as one. */
    number?: boolean;
    unit: string;
    /** Room for at least this many characters before the field grows. */
    digits?: number;
    inputClass?: string;
    className?: string;
    style?: CSSProperties;
    title?: string;
};

export default function DashUnitField({ value, onValueChange, number = false, unit, digits = 4, inputClass, className, style, title, ...inputAttrs }: Props) {
    const unitId = useId();

    const length = String(value ?? '').length;
    const width = `calc(${Math.min(Math.max(length, digits), 12)}ch + 2px)`;

    function set(raw: string): void {
        if (!number) {
            onValueChange?.(raw);

            return;
        }
        const parsed = Number.parseFloat(raw);
        onValueChange?.(Number.isNaN(parsed) ? raw : parsed);
    }

    return (
        <div className={cn('dash-field w-fit max-w-full gap-0 overflow-hidden pr-0', className)} style={style} title={title}>
            <input {...inputAttrs} value={value ?? ''} onChange={(e) => set(e.target.value)} className={cn('flex-none! tabular-nums', inputClass)} style={{ width }} aria-describedby={unitId} />
            <span id={unitId} className="ml-2.5 flex shrink-0 items-center self-stretch border-l-[0.5px] border-edge-field bg-surface-field-readonly px-2.5 text-[12px] text-fg-muted select-none">
                {unit}
            </span>
        </div>
    );
}
