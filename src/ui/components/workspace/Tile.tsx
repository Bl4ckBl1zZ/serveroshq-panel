/** resources/js/components/workspace/Tile.vue */
import { useContext, useId } from 'react';
import type { ComponentType, ReactNode } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import SettingsSection from '@/ui/components/workspace/settings/SettingsSection';
import { SETTINGS_SECTIONS } from '@/ui/components/workspace/settings/sections';
import { cn } from '@/ui/lib/utils';

type Props = {
    title?: string;
    description?: string;
    icon?: ComponentType<{ className?: string; strokeWidth?: number | string }> | FilledIconName;
    danger?: boolean;
    padded?: boolean;
    wide?: boolean;
    /** The #head slot (replaces the title block). */
    head?: ReactNode;
    /** The #actions slot. */
    actions?: ReactNode;
    /** The #footer slot. */
    footer?: ReactNode;
    children?: ReactNode;
    className?: string;
    /** Falls through to the root, like Vue's attribute fallthrough. */
    id?: string;
};

export default function Tile({ title, description, icon, danger = false, padded = true, wide = false, head, actions, footer, children, className, id }: Props) {
    const headingId = useId();
    const sectioned = useContext(SETTINGS_SECTIONS);

    if (sectioned) {
        return (
            <SettingsSection id={id} title={title} description={description} icon={icon} danger={danger} padded={padded} wide={wide} head={head} actions={actions} footer={footer} className={className}>
                {children}
            </SettingsSection>
        );
    }

    const Icon = icon && typeof icon !== 'string' ? icon : null;

    return (
        <section id={id} className={cn('ds-tile flex min-w-0 flex-col', danger && 'ds-tile-danger', className)} aria-labelledby={title ? headingId : undefined}>
            {title || head ? (
                <>
                    <div className="ds-tile-head flex min-h-12 flex-wrap items-center gap-x-2.5 gap-y-2 px-4 py-2.5">
                        {icon ? (
                            <span className="ds-icon-chip" aria-hidden="true">
                                {typeof icon === 'string' ? <FilledIcon name={icon} size={15} /> : Icon ? <Icon strokeWidth={1.75} /> : null}
                            </span>
                        ) : null}
                        {head ?? (
                            <div className="flex min-w-0 grow basis-48 flex-col">
                                <h2 id={headingId} className={cn('text-[14px]/5 font-medium', danger && 'text-(--ds-red)')}>
                                    {title}
                                </h2>
                                {description ? <p className="text-[13px]/5 text-(--ds-text-muted)">{description}</p> : null}
                            </div>
                        )}
                        {actions ? <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
                    </div>
                    <div className="ds-tile-divider" />
                </>
            ) : null}

            <div className={cn('ds-tile-body flex grow flex-col', padded && 'p-4')}>{children}</div>

            {footer ? (
                <>
                    <div className="ds-tile-divider" />
                    <div className="ds-tile-head flex flex-wrap items-center justify-end gap-2 px-4 py-2.5">{footer}</div>
                </>
            ) : null}
        </section>
    );
}
