/** resources/js/composables/useKeyboardInset.ts */
import { useEffect } from 'react';

// On a phone, how much of the window the on-screen keyboard covers, as --keyboard-inset on <html>,
// with the height still visible as --visual-height. iOS doesn't shrink the page for the keyboard,
// so a sheet pinned to the bottom would otherwise sit behind it, under the field you're typing in.
export function useKeyboardInset(enabled: boolean): void {
    useEffect(() => {
        const view = window.visualViewport;
        if (!enabled || !view) return;

        const root = document.documentElement.style;

        function update(): void {
            const covered = Math.max(0, window.innerHeight - view!.height - view!.offsetTop);
            root.setProperty('--keyboard-inset', `${Math.round(covered)}px`);
            root.setProperty('--visual-height', `${Math.round(view!.height)}px`);
        }

        view.addEventListener('resize', update);
        view.addEventListener('scroll', update);
        update();

        return () => {
            view.removeEventListener('resize', update);
            view.removeEventListener('scroll', update);
            root.removeProperty('--keyboard-inset');
            root.removeProperty('--visual-height');
        };
    }, [enabled]);
}
