/** resources/js/composables/useCurrentUrl.ts */
import type { InertiaLinkProps } from '@/ui/lib/inertia';
import { usePage } from '@/ui/lib/inertia';
import { toUrl } from '@/ui/lib/utils';

type Href = NonNullable<InertiaLinkProps['href']>;

export type UseCurrentUrlReturn = {
    currentUrl: string;
    isCurrentUrl: (urlToCheck: Href, currentUrl?: string, startsWith?: boolean) => boolean;
    isCurrentOrParentUrl: (urlToCheck: Href, currentUrl?: string) => boolean;
    whenCurrentUrl: <T, F = null>(urlToCheck: Href, ifTrue: T, ifFalse?: F) => T | F;
};

function hrefString(href: Href): string {
    return toUrl(href as string | { url: string });
}

export function useCurrentUrl(): UseCurrentUrlReturn {
    const page = usePage();
    // The pathname doesn't depend on the origin, so the server and the browser agree.
    const currentUrlValue = new URL(page.url, 'http://localhost').pathname;

    function isCurrentUrl(urlToCheck: Href, currentUrl?: string, startsWith: boolean = false) {
        const urlToCompare = currentUrl ?? currentUrlValue;
        const urlString = hrefString(urlToCheck);

        const comparePath = (path: string): boolean => (startsWith ? urlToCompare.startsWith(path) : path === urlToCompare);

        if (!urlString.startsWith('http')) {
            return comparePath(urlString);
        }

        try {
            const absoluteUrl = new URL(urlString);

            return comparePath(absoluteUrl.pathname);
        } catch {
            return false;
        }
    }

    function isCurrentOrParentUrl(urlToCheck: Href, currentUrl?: string) {
        return isCurrentUrl(urlToCheck, currentUrl, true);
    }

    function whenCurrentUrl<T, F = null>(urlToCheck: Href, ifTrue: T, ifFalse: F = null as F): T | F {
        return isCurrentUrl(urlToCheck) ? ifTrue : ifFalse;
    }

    return {
        currentUrl: currentUrlValue,
        isCurrentUrl,
        isCurrentOrParentUrl,
        whenCurrentUrl,
    };
}
