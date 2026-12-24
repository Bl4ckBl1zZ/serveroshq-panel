'use client';

/** resources/js/components/workspace/shell/mobile/ConnectionBar.vue */
import { CircleCheck, WifiOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';

// A slim line at the top of the page when the panel can't be reached: the phone is offline, or a
// request failed on the way. The page stays as it was, with the time it was last up to date. When
// the connection comes back the page reloads itself and the line says so for a moment.
export default function ConnectionBar() {
    const [state, setState] = useState<'offline' | 'back' | null>(null);
    const [seenAt, setSeenAt] = useState(() => new Date());

    useEffect(() => {
        let offline = false;
        let backTimer: ReturnType<typeof setTimeout> | undefined;

        function wentOffline(): void {
            offline = true;
            clearTimeout(backTimer);
            setState('offline');
        }

        function cameBack(reload: boolean): void {
            if (!offline) return;

            offline = false;
            clearTimeout(backTimer);
            setState('back');
            backTimer = setTimeout(() => setState(null), 2400);

            if (reload) router.reload();
        }

        const onOnline = () => cameBack(true);

        if (navigator.onLine === false) wentOffline();
        window.addEventListener('offline', wentOffline);
        window.addEventListener('online', onOnline);
        const stops = [
            router.on('success', () => {
                setSeenAt(new Date());
                cameBack(false);
            }),
            router.on('networkError', () => wentOffline()),
        ];

        return () => {
            clearTimeout(backTimer);
            window.removeEventListener('offline', wentOffline);
            window.removeEventListener('online', onOnline);
            stops.forEach((stop) => stop());
        };
    }, []);

    const line = 'flex items-center gap-2 border-b-[0.5px] border-edge bg-surface-card px-4 py-2 text-[13px]/5 text-fg-secondary';

    return (
        <div role="status" aria-live="polite" className="shrink-0 empty:hidden">
            {state === 'offline' ? (
                <p className={line} data-test="connection-offline">
                    <WifiOff className="size-4 shrink-0 text-(--ds-amber)" strokeWidth={1.8} aria-hidden="true" />
                    <span className="min-w-0">
                        {trans('You’re offline. Showing what you saw at :time.', { time: seenAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) })}
                    </span>
                </p>
            ) : state === 'back' ? (
                <p className={line}>
                    <CircleCheck className="size-4 shrink-0 text-(--ds-green)" strokeWidth={1.8} aria-hidden="true" />
                    <span>{trans('Back online')}</span>
                </p>
            ) : null}
        </div>
    );
}
