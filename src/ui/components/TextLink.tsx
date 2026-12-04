/** resources/js/components/TextLink.vue */
import type { ReactNode } from 'react';
import { Link } from '@/ui/lib/inertia';
import type { InertiaLinkProps } from '@/ui/lib/inertia';

type LinkMethod = NonNullable<InertiaLinkProps['method']>;

type Props = {
    /** A URL or a Wayfinder route (`request()`), whose method the link keeps. */
    href: string | { url: string; method: string };
    tabIndex?: number;
    method?: LinkMethod;
    as?: InertiaLinkProps['as'];
    /** Falls through to the root, appended as Vue does (no tailwind-merge). */
    className?: string;
    children?: ReactNode;
};

const base =
    'text-foreground underline decoration-neutral-300 underline-offset-4 transition-colors duration-300 ease-out hover:decoration-current! dark:decoration-neutral-500';

export default function TextLink({ href, tabIndex, method, as, className, children }: Props) {
    const url = typeof href === 'string' ? href : href.url;
    const routeMethod = typeof href === 'string' ? undefined : (href.method as LinkMethod);

    return (
        <Link href={url} tabIndex={tabIndex} method={method ?? routeMethod} as={as} className={className ? `${base} ${className}` : base}>
            {children}
        </Link>
    );
}
