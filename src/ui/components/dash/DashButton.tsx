/** resources/js/components/dash/DashButton.vue */
import { LoaderCircle } from 'lucide-react';
import type { ComponentType, MouseEvent, ReactNode } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

export type DashButtonIcon = ComponentType<{ className?: string; strokeWidth?: number | string }> | FilledIconName;

export type DashButtonProps = {
    variant?: 'primary' | 'secondary' | 'danger';
    size?: 'md' | 'sm';
    icon?: DashButtonIcon;
    label?: string;
    href?: string;
    external?: boolean;
    /** The link is a file to save (a ZIP, a CSV), not a page to visit. */
    download?: boolean;
    type?: 'button' | 'submit' | 'reset';
    disabled?: boolean;
    loading?: boolean;
    block?: boolean;
    children?: ReactNode;
    className?: string;
    onClick?: (event: MouseEvent<Element>) => void;
    // Vue passed any other attribute (aria-*, data-*, title, form...) to the root element.
    [attr: string]: unknown;
};

export default function DashButton({
    variant = 'secondary',
    size = 'md',
    icon,
    label,
    href,
    external = false,
    download = false,
    type = 'button',
    disabled = false,
    loading = false,
    block = false,
    children,
    className,
    onClick,
    ...attrs
}: DashButtonProps) {
    const hasContent = children !== undefined && children !== null && children !== false;
    const iconName = typeof icon === 'string' ? icon : null;
    const IconComponent = icon && typeof icon !== 'string' ? icon : null;
    const inactive = disabled || loading;
    const classes = cn(
        'dash-button',
        `dash-button--${variant}`,
        size === 'sm' && 'dash-button--sm',
        !label && !hasContent && 'dash-button--icon',
        block && 'w-full',
        className,
    );
    const content = hasContent ? children : label;
    const iconNode = iconName ? <FilledIcon name={iconName} /> : IconComponent ? <IconComponent strokeWidth={1.4} /> : null;
    // A link can't be disabled, so an inactive one swallows the click.
    const linkClick = inactive ? (event: MouseEvent<Element>) => event.preventDefault() : onClick;

    // Inertia's Link only visits the panel's own pages: a mail or phone link it would
    // turn into a page address under the workspace, and a file it fetches in the
    // background and drops instead of saving, so those are plain anchors.
    if (href && (external || download || /^(mailto|tel):/i.test(href))) {
        return (
            <a {...attrs} href={href} target={external ? '_blank' : undefined} rel={external ? 'noopener' : undefined} download={download ? '' : undefined} className={classes} aria-disabled={inactive || undefined} onClick={linkClick}>
                {iconNode}
                {content}
            </a>
        );
    }

    if (href) {
        return (
            <Link {...attrs} href={href} className={classes} aria-disabled={inactive || undefined} onClick={linkClick}>
                {iconNode}
                {content}
            </Link>
        );
    }

    return (
        <button {...attrs} type={type} className={classes} disabled={inactive} aria-busy={loading || undefined} onClick={onClick}>
            {loading ? <LoaderCircle className="animate-spin" strokeWidth={1.4} /> : iconNode}
            {content}
        </button>
    );
}
