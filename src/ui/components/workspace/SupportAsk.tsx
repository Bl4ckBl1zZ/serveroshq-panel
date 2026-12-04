/** resources/js/components/workspace/SupportAsk.vue */
import { X } from 'lucide-react';
import { useState } from 'react';
import { appButtonClasses } from '@/ui/lib/appButton';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { SolarHeartPulse as Heart } from '@/ui/lib/solarIcons';

const AWAY_DAYS = 90;

// Dismissed for a few months, in this browser. Storage can be blocked or
// empty (a private window), and then the card simply shows again.
function storageKey(workspaceId: number): string {
    return `serveros:support-ask:${workspaceId}`;
}

function dismissedRecently(key: string): boolean {
    try {
        const at = Number(localStorage.getItem(key));
        return at > 0 && Date.now() - at < AWAY_DAYS * 86_400_000;
    } catch {
        return false;
    }
}

export default function SupportAsk({ ask, workspaceId }: { ask: { donateUrl: string; licenseUrl: string }; workspaceId: number }) {
    const key = storageKey(workspaceId);
    const mounted = useMounted();
    const [dismissed, setDismissed] = useState(false);
    const shown = mounted && !dismissed && !dismissedRecently(key);

    function dismiss(): void {
        setDismissed(true);
        try {
            localStorage.setItem(key, String(Date.now()));
        } catch {
            // Nothing to remember it in: it shows again next time.
        }
    }

    if (!shown) return null;

    return (
        <section className="ds-tile relative flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center" aria-label={trans('Support ServerOS')}>
            <span
                className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-(--ds-border) bg-(--ds-field) text-(--ds-text-secondary)"
                aria-hidden="true"
            >
                <Heart className="size-5" />
            </span>
            <div className="min-w-0 flex-1 pr-6 sm:pr-0">
                <h2 className="text-[14px]/5 font-medium">{trans('Enjoying ServerOS? Help keep it going.')}</h2>
                <p className="mt-0.5 text-[13px]/5 text-(--ds-text-muted)">
                    {trans(
                        'Self-hosting is free and the code is open. A donation pays for the time that goes into it, and a Business license adds single sign-on, custom roles and a status page for every machine.',
                    )}
                </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2 sm:mr-6">
                <a href={ask.donateUrl} target="_blank" rel="noopener" className={appButtonClasses('primary', 'sm')} onClick={dismiss}>
                    {trans('Donate')}
                </a>
                <a href={ask.licenseUrl} target="_blank" rel="noopener" className={appButtonClasses('secondary', 'sm')} onClick={dismiss}>
                    {trans('Get a license')}
                </a>
                <button type="button" className={appButtonClasses('quiet', 'sm')} onClick={dismiss}>
                    {trans('Maybe later')}
                </button>
            </div>
            <button
                type="button"
                className="absolute top-3 right-3 flex size-7 cursor-pointer items-center justify-center rounded-md text-(--ds-text-faint) hover:bg-(--ds-hover) hover:text-(--ds-text) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)"
                aria-label={trans('Close')}
                onClick={dismiss}
            >
                <X className="size-4" strokeWidth={1.75} />
            </button>
        </section>
    );
}
