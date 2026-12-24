'use client';

/** resources/js/components/workspace/shell/SidebarNewDashboard.vue */
import { useState, useSyncExternalStore } from 'react';
import close from '@/ui/components/dash/assets/close-small.svg';
import DashButton from '@/ui/components/dash/DashButton';
import { useDashboardDesign } from '@/ui/composables/useDashboardDesign';
import { trans } from '@/ui/lib/i18n';

// On the classic dashboard, a card at the foot of the sidebar offers the new one. Dismissing it
// hides it on this browser for a month; switching happens at once, and Settings › Appearance
// switches back.
const DISMISS_DAYS = 30;
const STORAGE_KEY = 'new-dashboard-prompt-dismissed';

const noSubscription = () => () => {};

function dismissedRecently(): boolean {
    try {
        const saved = window.localStorage.getItem(STORAGE_KEY);

        return saved !== null && Date.now() - Number(saved) < DISMISS_DAYS * 86_400_000;
    } catch {
        return false;
    }
}

export default function SidebarNewDashboard() {
    const { isNew, setDesign } = useDashboardDesign();
    // Hidden on the server and while hydrating: only the browser knows whether it was dismissed.
    const saved = useSyncExternalStore(noSubscription, dismissedRecently, () => true);
    const [dismissedNow, setDismissedNow] = useState(false);

    function dismiss(): void {
        setDismissedNow(true);
        try {
            window.localStorage.setItem(STORAGE_KEY, String(Date.now()));
        } catch {
            // private mode: dismissed for this visit
        }
    }

    if (isNew || saved || dismissedNow) {
        return null;
    }

    return (
        <div className="shrink-0 px-3 pt-1 pb-3">
            <div className="relative flex w-full flex-col overflow-clip rounded-[9px] border-[0.5px] border-edge-row bg-surface-main shadow-card" data-test="new-dashboard-prompt">
                <div className="flex flex-col gap-0.5 px-3 pt-2.5 pb-3">
                    <p className="text-[13px]/[18px] font-medium tracking-[-0.01em] text-fg-primary">{trans('Try the new dashboard')}</p>
                    <p className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">{trans('Each page on its own panel, with search at the top. You can switch back any time.')}</p>
                    <div className="pt-2.5">
                        <DashButton size="sm" block label={trans('Try it')} onClick={() => setDesign('new')} />
                    </div>
                </div>
                <button
                    type="button"
                    className="absolute top-[5.5px] right-[5.5px] flex size-5 cursor-pointer items-center justify-center rounded-[5px] text-fg-faint transition-colors hover:bg-surface-raised hover:text-fg-tertiary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                    aria-label={trans('Dismiss')}
                    onClick={dismiss}
                >
                    <span className="flex size-3" aria-hidden="true" dangerouslySetInnerHTML={{ __html: close }} />
                </button>
            </div>
        </div>
    );
}
