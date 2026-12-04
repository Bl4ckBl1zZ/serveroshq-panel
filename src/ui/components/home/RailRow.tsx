/** resources/js/components/home/RailRow.vue */
import type { MouseEvent, ReactNode } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { Link } from '@/ui/lib/inertia';

type Props = {
    title: string;
    description?: string | null;
    icon?: FilledIconName;
    logo?: string;
    href?: string;
    external?: boolean;
    kbd?: string;
    dialog?: boolean;
    /** The #tile slot. */
    tile?: ReactNode;
    /** The #trail slot. */
    trail?: ReactNode;
    onClick?: (event: MouseEvent<Element>) => void;
    /** Vue passed other attributes (aria-controls, aria-expanded) to the root. */
    'aria-controls'?: string;
    'aria-expanded'?: boolean;
};

export default function RailRow({ title, description, icon, logo, href, external = false, kbd, dialog = false, tile, trail, onClick, ...attrs }: Props) {
    const className =
        'group flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] py-1.5 pr-2 pl-1.5 text-left transition-colors duration-100 hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-(--ds-ring)';

    const content = (
        <>
            <span
                className="flex size-7 shrink-0 items-center justify-center rounded-[7px] border-[0.5px] border-edge-control bg-surface-raised shadow-[0_1px_1.5px_rgb(0_0_0/0.55),inset_0_1px_0_rgb(255_255_255/0.05)]"
                aria-hidden="true"
            >
                {tile ?? (logo ? <BrandLogo name={logo} size={14} /> : icon ? <FilledIcon name={icon} className="text-fg-muted" /> : null)}
            </span>
            <span className="flex min-w-0 grow flex-col">
                <span className="truncate text-[13px]/[18px] font-medium text-fg-primary">{title}</span>
                {description ? <span className="truncate text-[12px]/4 text-fg-tertiary">{description}</span> : null}
            </span>
            {trail ??
                (kbd ? (
                    <kbd className="flex shrink-0 items-center rounded-[4px] border-[0.5px] border-edge-strong bg-surface-avatar px-[5px] py-px font-ui-mono text-[11px]/4 text-fg-muted pointer-coarse:hidden">
                        {kbd}
                    </kbd>
                ) : (
                    <FilledIcon name="chevron-right" className="text-fg-secondary" />
                ))}
        </>
    );

    if (href) {
        return external ? (
            <a {...attrs} href={href} target="_blank" rel="noopener" className={className} onClick={onClick}>
                {content}
            </a>
        ) : (
            <Link {...attrs} href={href} className={className} onClick={onClick}>
                {content}
            </Link>
        );
    }

    return (
        <button {...attrs} type="button" aria-haspopup={dialog ? 'dialog' : undefined} className={className} onClick={onClick}>
            {content}
        </button>
    );
}
