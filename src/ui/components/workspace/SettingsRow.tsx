/** resources/js/components/workspace/SettingsRow.vue */
import type { ReactNode } from 'react';
import { cn } from '@/ui/lib/utils';

type Props = {
    label: string;
    inputId?: string;
    hint?: string;
    wide?: boolean;
    className?: string;
    children?: ReactNode;
};

export default function SettingsRow({ label, inputId, hint, wide, className, children }: Props) {
    return (
        <div className={cn('flex min-w-0 flex-col gap-2', { 'md:col-span-2': wide }, className)}>
            {inputId ? (
                <label htmlFor={inputId} className="text-[13px]/5 font-medium text-(--ds-text-muted)">
                    {label}
                </label>
            ) : (
                <span className="text-[13px]/5 font-medium text-(--ds-text-muted)">{label}</span>
            )}
            {children}
            {hint ? <p className="text-[13px]/5 text-(--ds-text-faint)">{hint}</p> : null}
        </div>
    );
}
