import { useEffect, useLayoutEffect } from 'react';

// Before paint, so a page never shows a frame in the other design's colours.
const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * Keeps `dash-new` on <html> while the layout is mounted. The new dashboard's colours hang off that
 * class, so menus and dialogs outside the layout get them too. The server sets it for the first page
 * (src/app/layout.tsx).
 */
export function useMarkDesign(on: boolean): void {
    useIsoLayoutEffect(() => {
        document.documentElement.classList.toggle('dash-new', on);
        return () => document.documentElement.classList.remove('dash-new');
    }, [on]);
}
