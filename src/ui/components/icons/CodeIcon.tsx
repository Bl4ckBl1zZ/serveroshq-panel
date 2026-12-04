/**
 * resources/js/components/icons/CodeIcon.vue
 *
 * Code, drawn to sit with ServersIcon (Solar duotone: a half-tone body,
 * solid details): a window with </> in it. Sized by its class, coloured by
 * currentColor.
 */
import type { SVGProps } from 'react';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export default function CodeIcon({ strokeWidth, ...props }: SVGProps<SVGSVGElement>) {
    return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...props}>
            <rect opacity=".5" x="2" y="3" width="20" height="18" rx="4.5" />
            <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8.75 8.5 5.25 12l3.5 3.5" />
                <path d="M15.25 8.5 18.75 12l-3.5 3.5" />
                <path d="m13.25 7.5-2.5 9" />
            </g>
        </svg>
    );
}
