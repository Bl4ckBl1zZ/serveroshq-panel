/** resources/js/components/workspace/settings/SettingsItemRow.vue */
import type { ReactNode } from 'react';

/** The `#title` and `#description` slots share the title / description props (text or nodes). */
export default function SettingsItemRow({
    title,
    description,
    icon,
    lead,
    actions,
    children,
}: {
    title?: ReactNode;
    description?: ReactNode;
    icon?: ReactNode;
    lead?: ReactNode;
    actions?: ReactNode;
    children?: ReactNode;
}) {
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3.5 gap-y-3 border-b-[0.5px] border-edge-row px-[18px] py-3.5 last:border-b-0 sm:flex-nowrap">
            {lead}
            {icon ? (
                <span
                    className="flex size-[30px] shrink-0 items-center justify-center overflow-hidden rounded-[7px] bg-surface-badge shadow-[0_1px_1.5px_rgb(0_0_0/0.5),inset_0_1px_0_rgb(255_255_255/0.05)]"
                    aria-hidden="true"
                >
                    {icon}
                </span>
            ) : null}
            <div className="flex min-w-0 flex-1 basis-40 flex-col gap-px">
                <span className="truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{title}</span>
                {description ? <span className="text-[12.5px]/[18px] tracking-[-0.005em] text-pretty text-fg-tertiary">{description}</span> : null}
                {children}
            </div>
            {actions ? <div className="flex shrink-0 flex-wrap items-center gap-3.5">{actions}</div> : null}
        </div>
    );
}
