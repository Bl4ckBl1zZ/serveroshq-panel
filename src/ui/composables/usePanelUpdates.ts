'use client';

/** resources/js/composables/usePanelUpdates.ts */
import { useEffect, useRef } from 'react';
import { suspectRestart } from '@/ui/composables/usePanelRestart';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { isAwayStatus } from '@/ui/lib/panelHealth';
import { toast } from '@/ui/lib/toast';
import { workspacePath } from '@/ui/lib/workspaceRoute';

const EVERY = 60_000;

export function usePanelUpdates(): void {
    const page = usePage();
    const version = useRef(page.version);

    useEffect(() => {
        version.current = page.version;
    });

    useEffect(() => {
        let offered = false;

        async function check(): Promise<void> {
            if (offered || document.hidden || !version.current) return;
            try {
                const response = await fetch(workspacePath('/panel-version'), {
                    credentials: 'same-origin',
                    headers: { Accept: 'application/json' },
                    cache: 'no-store',
                });
                if (!response.ok) {
                    if (isAwayStatus(response.status)) suspectRestart();
                    return;
                }
                const { version: latest } = (await response.json()) as {
                    version?: string | null;
                };
                if (!latest || latest === version.current) return;
            } catch {
                suspectRestart();
                return;
            }

            offer();
        }

        function offer(): void {
            if (offered) return;
            offered = true;
            clearInterval(timer);
            toast.info(trans('ServerOS has been updated'), {
                description: trans('Reload to get the newest version.'),
                duration: Infinity,
                action: {
                    label: trans('Reload'),
                    onClick: () => window.location.reload(),
                },
            });
        }

        function onVisible(): void {
            if (!document.hidden) void check();
        }

        const timer = setInterval(() => void check(), EVERY);
        document.addEventListener('visibilitychange', onVisible);
        const stopListening = router.on('location', (event) => {
            if ((event.detail as { versionChange?: boolean }).versionChange) offer();
        });

        return () => {
            stopListening();
            clearInterval(timer);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, []);
}
