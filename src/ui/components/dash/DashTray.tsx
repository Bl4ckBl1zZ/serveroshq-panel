/** resources/js/components/dash/DashTray.vue */
import { createElement, useId } from 'react';
import type { HTMLAttributes, ReactNode } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { cn } from '@/ui/lib/utils';

type Props = Omit<HTMLAttributes<HTMLElement>, 'title'> & {
    /** A filled icon's name, or a node (the #icon slot). */
    icon?: FilledIconName | ReactNode;
    title?: ReactNode;
    meta?: ReactNode;
    as?: string;
    panelClass?: string;
    /** The #actions slot. */
    actions?: ReactNode;
};

export default function DashTray({ icon, title = '', meta = null, as = 'section', panelClass = '', actions, className, children, ...rest }: Props) {
    const headingId = useId();
    const titled = title !== '' && title !== null && title !== undefined && title !== false;
    const hasMeta = meta !== null && meta !== undefined && meta !== '' && meta !== false;

    return createElement(
        as,
        {
            ...rest,
            className: cn('flex min-w-0 flex-col rounded-[14px] border-[0.5px] border-edge-tray bg-surface-tray px-[5px] pb-[5px] shadow-card', className),
            'aria-labelledby': titled ? headingId : undefined,
        },
        <header className="flex min-h-[43px] min-w-0 items-center gap-[9px] pt-3 pr-[11px] pb-[11px] pl-[13px]">
            {typeof icon === 'string' ? <FilledIcon name={icon as FilledIconName} size={15} className="text-fg-muted" /> : (icon ?? null)}
            {titled ? (
                <h2 id={headingId} className="min-w-0 shrink-0 truncate text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary">
                    {title}
                </h2>
            ) : null}
            {hasMeta ? <span className="min-w-0 truncate text-[13px]/5 tracking-[-0.005em] text-fg-muted">{meta}</span> : null}
            <span className="grow" />
            {actions}
        </header>,
        <div className={cn('flex min-h-0 grow flex-col overflow-hidden rounded-[10px] border-[0.5px] border-edge-tray-panel bg-surface-tray-panel shadow-[0_-0.5px_0_var(--dash-tray-panel-lip)]', panelClass)}>{children}</div>,
    );
}
