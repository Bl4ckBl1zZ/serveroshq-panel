/** resources/js/components/machines/settings/SettingsRow.vue */
import type { ReactNode } from 'react';
import { cn } from '@/ui/lib/utils';

/** The `#label` slot is labelSlot (it replaces the label and the hint); `#below` is below. */
export default function SettingsRow({
    label,
    hint = null,
    mono,
    error = null,
    labelFor,
    stack,
    labelSlot,
    below,
    children,
}: {
    label?: string;
    hint?: string | null;
    mono?: boolean;
    error?: string | null;
    labelFor?: string;
    stack?: boolean;
    labelSlot?: ReactNode;
    below?: ReactNode;
    children?: ReactNode;
}) {
    const labelClass = cn('truncate', mono ? 'font-ui-mono text-[12px]/[18px] text-fg-primary' : 'text-[13px]/5 tracking-[-0.005em] text-fg-primary');

    return (
        <div className="flex min-h-[52px] flex-col justify-center border-b-[0.5px] border-edge-tabs py-2 last:border-b-0">
            <div className={cn('flex min-h-8 gap-x-4 gap-y-2', stack ? 'flex-col items-stretch' : 'flex-wrap items-center sm:flex-nowrap')}>
                <div className={cn('flex min-w-0 flex-1 flex-col', !stack && 'max-sm:basis-40')}>
                    {labelSlot !== undefined ? (
                        labelSlot
                    ) : (
                        <>
                            {labelFor ? (
                                <label htmlFor={labelFor} className={labelClass}>
                                    {label}
                                </label>
                            ) : (
                                <span className={labelClass}>{label}</span>
                            )}
                            {hint ? <span className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">{hint}</span> : null}
                        </>
                    )}
                </div>
                <div className={cn('flex min-w-0 items-center gap-x-4 gap-y-2', stack ? '' : 'flex-wrap justify-end max-sm:grow')}>{children}</div>
            </div>
            {below}
            {error ? (
                <p className="pt-1.5 text-right text-[12px]/4 text-status-down" role="alert">
                    {error}
                </p>
            ) : null}
        </div>
    );
}
