/** resources/js/components/workspace/AppButton.vue */
import type { ButtonHTMLAttributes, MouseEvent, ReactNode } from 'react';
import { appButtonClasses } from '@/ui/lib/appButton';
import type { AppButtonSize, AppButtonVariant } from '@/ui/lib/appButton';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'onClick'> & {
    variant?: AppButtonVariant;
    size?: AppButtonSize;
    href?: string | { url: string; method?: string };
    type?: 'button' | 'submit';
    disabled?: boolean;
    children?: ReactNode;
    onClick?: (event: MouseEvent<Element>) => void;
};

export default function AppButton({ variant = 'secondary', size = 'md', href, type = 'button', disabled = false, className, children, onClick, ...attrs }: Props) {
    const classes = cn(appButtonClasses(variant, size), className);

    // A disabled link renders as a disabled button, so it can't navigate.
    if (href !== undefined && !disabled) {
        const url = typeof href === 'string' ? href : href.url;
        return (
            <Link href={url} className={classes} onClick={onClick}>
                {children}
            </Link>
        );
    }

    return (
        <button {...attrs} type={type} disabled={disabled} className={classes} onClick={onClick}>
            {children}
        </button>
    );
}
