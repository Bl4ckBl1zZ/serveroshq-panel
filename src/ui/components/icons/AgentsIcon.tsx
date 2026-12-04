/** resources/js/components/icons/AgentsIcon.vue */
import type { SVGProps } from 'react';

// Agents, drawn to sit with ServersIcon (Solar duotone: a half-tone body,
// solid details): a window with a prompt being typed, and the pointer doing
// the work. Sized by its class, coloured by currentColor.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export default function AgentsIcon({ strokeWidth, ...props }: SVGProps<SVGSVGElement>) {
    return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...props}>
            <path
                opacity=".5"
                d="M2 10c0-3.77 0-5.66 1.17-6.83C4.34 2 6.23 2 10 2h4c3.77 0 5.66 0 6.83 1.17C22 4.34 22 6.23 22 10v1.2l-5.94-2.16c-2.2-.8-3.3-1.2-4.09-.66-.79.54-.79 1.71-.79 4.05 0 1.5 0 2.25.32 2.86l.06.1c.33.6.95 1.02 2.2 1.86l1.1.74H10c-3.77 0-5.66 0-6.83-1.17C2 15.66 2 13.77 2 10Z"
            />
            <path
                d="M5.47 6.97a.75.75 0 0 1 1.06 0l2 2a.75.75 0 0 1 0 1.06l-2 2a.75.75 0 1 1-1.06-1.06L6.94 9.5 5.47 8.03a.75.75 0 0 1 0-1.06ZM9.75 12.5a.75.75 0 0 1 .75-.75h.25a.75.75 0 0 1 0 1.5h-.25a.75.75 0 0 1-.75-.75Z"
            />
            <path
                d="M13.06 9.86c-.48-.18-.92.26-.74.74l3.82 10.24c.2.53.95.52 1.13-.02l1.18-3.48 3.48-1.18c.54-.18.55-.93.02-1.13L13.06 9.86Z"
            />
        </svg>
    );
}
