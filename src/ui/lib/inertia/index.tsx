'use client';

/**
 * '@inertiajs/vue3' for the React pages: the same Inertia 3 client
 * (@inertiajs/react), talking to the kernel through the Inertia protocol
 * (X-Inertia visits, partial reloads, deferred props, 409 locations, flash).
 *
 *   import { Form, Head, Link, router, useForm, usePage } from '@/ui/lib/inertia';
 *
 * Head renders React 19 <title>/<meta> (server rendered and hoisted), with the
 * same title format as resources/js/app.ts.
 */
import { usePage } from '@inertiajs/react';
import type { ReactNode } from 'react';
import { requestScope } from '@/ui/lib/requestScope';
import type { SharedProps } from '@/ui/types';

export {
    Deferred,
    Form,
    InfiniteScroll,
    Link,
    WhenVisible,
    http,
    progress,
    resetLayoutProps,
    router,
    setLayoutProps,
    useForm,
    useFormContext,
    useHttp,
    usePage,
    usePoll,
    usePrefetch,
} from '@inertiajs/react';
export type { InertiaFormProps, InertiaLinkProps } from '@inertiajs/react';

export const APP_NAME = process.env.NEXT_PUBLIC_APP_NAME || 'ServerOS';

/** resources/js/app.ts title callback. */
export function pageTitle(title: string | null | undefined, page?: { component?: string; props?: Record<string, unknown> }): string {
    if (!title) return APP_NAME;
    if (page?.props?.pageTitle && page.component === 'status/Show') return title;
    return `${title} - ${APP_NAME}`;
}

/** <Head title="..."> (Inertia's Head); children may be <meta>/<link> tags. */
export function Head({ title, children }: { title?: string; children?: ReactNode }) {
    const page = usePage();
    return (
        <>
            {title !== undefined ? <title>{pageTitle(title, page)}</title> : null}
            {children}
        </>
    );
}

/** usePage() typed with the shared props (resources/js/types/global.d.ts). */
export function useSharedPage<P extends Record<string, unknown> = Record<string, unknown>>() {
    return usePage<SharedProps & P>();
}

type AnyPage = { component: string; url: string; props: Record<string, unknown> & Partial<SharedProps> };

let current: AnyPage | null = null;
let tracking = false;

/**
 * The page on screen, for plain functions that read it outside a component
 * (Vue's usePage() worked anywhere; React's is a hook). In the browser PageRenderer
 * sets it for each render; Inertia's `navigate`, `success` and `error` events keep it current.
 * On the server it is the request's page (see requestScope).
 */
export function setCurrentPage(page: AnyPage): void {
    current = page;
    if (!tracking && typeof window !== 'undefined') {
        tracking = true;
        // Imported lazily so this module stays usable on the server.
        // `navigate` skips replace visits (same-URL redirects, partial reloads); `success` and `error` carry the merged page then.
        void import('@inertiajs/react').then(({ router }) => {
            router.on('navigate', (event) => (current = event.detail.page as unknown as AnyPage));
            router.on('success', (event) => (current = event.detail.page as unknown as AnyPage));
            router.on('error', (event) => {
                const page = (event.detail as { page?: unknown }).page;
                if (page) current = page as AnyPage;
            });
        });
    }
}

export function currentPage(): AnyPage {
    return (requestScope()?.page as AnyPage | undefined) ?? current ?? { component: '', url: '/', props: {} };
}
