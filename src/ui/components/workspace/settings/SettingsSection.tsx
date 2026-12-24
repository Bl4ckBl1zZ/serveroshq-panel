/** resources/js/components/workspace/settings/SettingsSection.vue */
import { createElement } from 'react';
import type { ComponentType, HTMLAttributes, ReactNode } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashTray from '@/ui/components/dash/DashTray';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { SETTINGS_SECTIONS } from '@/ui/components/workspace/settings/sections';
import { trayIcon } from '@/ui/components/workspace/settings/trayIcons';
import { cn } from '@/ui/lib/utils';

type IconComponent = ComponentType<{ className?: string; size?: number | string; strokeWidth?: number | string }>;

type Props = Omit<HTMLAttributes<HTMLElement>, 'title'> & {
    title?: string;
    description?: string;
    icon?: IconComponent | FilledIconName;
    logo?: string;
    danger?: boolean;
    padded?: boolean;
    wide?: boolean;
    /** The #head slot (replaces the title). */
    head?: ReactNode;
    /** The #actions slot. */
    actions?: ReactNode;
    /** The #footer slot. */
    footer?: ReactNode;
    children?: ReactNode;
};

export default function SettingsSection({
    title,
    description,
    icon = undefined,
    logo = undefined,
    danger = false,
    padded = true,
    wide: _wide,
    head,
    actions,
    footer,
    children,
    className,
    ...attrs
}: Props) {
    const resolved = trayIcon(icon);
    const filled = typeof resolved === 'string' ? resolved : undefined;
    const Component = typeof resolved === 'string' ? undefined : resolved;
    // A long description wraps badly beside the title, so it gets a line of its own under it.
    const stacked = (description?.length ?? 0) > 80;
    const panelClass =
        'pt-3 [--tile-bg:var(--dash-bg-tray-panel)] [--tile-edge:var(--dash-edge-row)] [--tile-head:var(--dash-bg-tray-panel)] [--tile-inner:var(--dash-bg-card-footer)] [--tile-rule:var(--dash-edge-row)]' +
        (danger ? ' border-status-down/60!' : '');

    const iconNode = logo ? <BrandLogo name={logo} size={15} /> : Component ? createElement(Component, { className: 'size-[15px] shrink-0 text-fg-muted', strokeWidth: 1.75 }) : filled;

    return (
        <SETTINGS_SECTIONS.Provider value={false}>
            <section className="settings-section flex min-w-0 flex-col border-t-[0.5px] border-edge-tabs py-7">
                <DashTray
                    {...attrs}
                    className={cn('scroll-mt-6', className)}
                    title={head !== undefined && head !== null ? head : (title ?? '')}
                    icon={iconNode}
                    panelClass={panelClass}
                    stacked={stacked}
                    meta={description ? stacked ? <span>{description}</span> : <span className="hidden whitespace-normal sm:inline">{description}</span> : null}
                    actions={actions ? <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{actions}</div> : undefined}
                >
                    {description && !stacked ? <p className="px-[18px] pt-1 text-[12.5px]/[18px] tracking-[-0.005em] text-pretty text-fg-tertiary sm:hidden">{description}</p> : null}
                    <div className={cn('flex grow flex-col', padded && 'px-[18px] py-4')}>{children}</div>
                    {footer ? <div className="dash-card-footer flex-wrap">{footer}</div> : null}
                </DashTray>
            </section>
        </SETTINGS_SECTIONS.Provider>
    );
}
