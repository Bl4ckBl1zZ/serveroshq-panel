/** resources/js/components/workspace/shell/mobile/usePullToRefresh.ts */
import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import { router } from '@/ui/lib/inertia';

/** How far to pull, after the drag is halved, before letting go reloads the page. */
export const PULL_THRESHOLD = 64;
const PULL_MAX = 96;
/** Where the page rests while it reloads. */
const PULL_HOLD = 52;
/** Long enough to see the spinner, so a quick reload doesn't look like nothing happened. */
const MIN_SPIN = 450;

// Pull to refresh in the phone layout: pull the page down from the top and let go past the line
// to reload it, keeping your place. It only takes over a drag that starts at the very top and
// goes mostly down, so sideways table scrolling and ordinary scrolling are left alone.
export function usePullToRefresh(target: RefObject<HTMLElement | null>, enabled: boolean): { distance: number; refreshing: boolean; dragging: boolean } {
    const [distance, setDistance] = useState(0);
    const [refreshing, setRefreshing] = useState(false);
    const [dragging, setDragging] = useState(false);

    useEffect(() => {
        const el = target.current;
        if (!enabled || !el) return;

        let startX = 0;
        let startY: number | null = null;
        let pulling = false;
        let armed = false;
        let reloading = false;
        let stopped = false;
        let settle: ReturnType<typeof setTimeout> | undefined;

        function start(event: TouchEvent): void {
            startY = null;

            if (reloading || el!.scrollTop > 0 || event.touches.length !== 1) return;

            startX = event.touches[0].clientX;
            startY = event.touches[0].clientY;
            pulling = false;
            armed = false;
        }

        function move(event: TouchEvent): void {
            if (startY === null) return;

            const dy = event.touches[0].clientY - startY;
            const dx = event.touches[0].clientX - startX;

            if (!pulling) {
                // Wait until the drag shows its direction, then let go of anything that isn't a pull down.
                if (Math.abs(dy) < 6 && Math.abs(dx) < 6) return;
                if (dy <= 0 || Math.abs(dx) > dy || el!.scrollTop > 0) {
                    startY = null;

                    return;
                }
                pulling = true;
                setDragging(true);
            }

            if (event.cancelable) event.preventDefault();

            const pulled = Math.max(0, Math.min(PULL_MAX, dy * 0.5));
            armed = pulled >= PULL_THRESHOLD;
            setDistance(pulled);
        }

        function end(): void {
            startY = null;

            if (!pulling) return;

            pulling = false;
            setDragging(false);

            if (armed) refresh();
            else setDistance(0);
            armed = false;
        }

        function refresh(): void {
            reloading = true;
            setRefreshing(true);
            setDistance(PULL_HOLD);
            const began = Date.now();

            router.reload({
                onFinish: () => {
                    if (stopped) return;
                    clearTimeout(settle);
                    settle = setTimeout(rest, Math.max(0, MIN_SPIN - (Date.now() - began)));
                },
            });
        }

        function rest(): void {
            reloading = false;
            setRefreshing(false);
            setDistance(0);
        }

        el.addEventListener('touchstart', start, { passive: true });
        // Not passive (React's own touch handlers are), so the pull can keep the browser from scrolling.
        el.addEventListener('touchmove', move, { passive: false });
        el.addEventListener('touchend', end);
        el.addEventListener('touchcancel', end);

        return () => {
            stopped = true;
            clearTimeout(settle);
            el.removeEventListener('touchstart', start);
            el.removeEventListener('touchmove', move);
            el.removeEventListener('touchend', end);
            el.removeEventListener('touchcancel', end);
            setDragging(false);
            rest();
        };
    }, [target, enabled]);

    return { distance, refreshing, dragging };
}
