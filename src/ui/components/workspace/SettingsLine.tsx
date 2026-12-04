/** resources/js/components/workspace/SettingsLine.vue */
import type { ReactNode } from 'react';

type Props = {
    label: string;
    hint?: string;
    inputId?: string;
    children?: ReactNode;
};

export default function SettingsLine({ label, hint, inputId, children }: Props) {
    return (
        <div className="ds-tile-row grid items-start gap-x-10 gap-y-2.5 px-5 py-4 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-0.5 md:pt-1.5">
                {inputId ? (
                    <label htmlFor={inputId} className="text-[13px]/5 font-medium">
                        {label}
                    </label>
                ) : (
                    <span className="text-[13px]/5 font-medium">{label}</span>
                )}
                {hint ? <p className="text-[13px]/5 text-(--ds-text-muted)">{hint}</p> : null}
            </div>
            <div className="flex min-w-0 flex-col gap-2">{children}</div>
        </div>
    );
}
