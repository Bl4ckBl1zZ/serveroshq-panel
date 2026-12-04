/** resources/js/components/integrations/SizeFields.vue */
import type { ServerSize } from '@/ui/components/integrations/integrations';
import { trans } from '@/ui/lib/i18n';

type Props = {
    maxCores?: number | null;
    maxMemoryGb?: number | null;
    minDiskGb?: number;
    errors?: Record<string, string>;
    value: ServerSize;
    onValueChange?: (value: ServerSize) => void;
};

const fieldClass =
    'h-8 w-full rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 text-[13px]/5 text-fg-primary tabular-nums shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)]';
const labelClass = 'text-[12.5px]/4 text-fg-tertiary';
const hintClass = 'text-[11.5px]/4 text-fg-muted';
const errorClass = 'text-[12px]/4 text-status-down';

export default function SizeFields({ maxCores = null, maxMemoryGb = null, minDiskGb = 1, errors = {}, value: size, onValueChange }: Props) {
    function set(key: keyof ServerSize, value: string): void {
        const number = Number(value);
        onValueChange?.({
            ...size,
            [key]: Number.isFinite(number) ? number : 0,
        });
    }

    return (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1.5">
                <span className={labelClass}>{trans('CPU cores')}</span>
                <input
                    value={size.cores}
                    type="number"
                    min="1"
                    max={maxCores ?? undefined}
                    step="1"
                    required
                    className={fieldClass}
                    onChange={(e) => set('cores', e.target.value)}
                />
                {errors.cores ? (
                    <span className={errorClass} role="alert">
                        {errors.cores}
                    </span>
                ) : maxCores ? (
                    <span className={hintClass}>{trans('Up to :count', { count: String(maxCores) })}</span>
                ) : null}
            </label>
            <label className="flex flex-col gap-1.5">
                <span className={labelClass}>{trans('Memory (GB)')}</span>
                <input
                    value={size.memoryGb}
                    type="number"
                    min="0.5"
                    max={maxMemoryGb ?? undefined}
                    step="0.5"
                    required
                    className={fieldClass}
                    onChange={(e) => set('memoryGb', e.target.value)}
                />
                {errors.memory_gb ? (
                    <span className={errorClass} role="alert">
                        {errors.memory_gb}
                    </span>
                ) : maxMemoryGb ? (
                    <span className={hintClass}>{trans('Up to :size GB', { size: String(maxMemoryGb) })}</span>
                ) : null}
            </label>
            <label className="flex flex-col gap-1.5">
                <span className={labelClass}>{trans('Disk (GB)')}</span>
                <input
                    value={size.diskGb}
                    type="number"
                    min={minDiskGb}
                    step="1"
                    required
                    className={fieldClass}
                    onChange={(e) => set('diskGb', e.target.value)}
                />
                {errors.disk_gb ? (
                    <span className={errorClass} role="alert">
                        {errors.disk_gb}
                    </span>
                ) : (
                    <span className={hintClass}>{trans('At least :size GB', { size: String(minDiskGb) })}</span>
                )}
            </label>
        </div>
    );
}
