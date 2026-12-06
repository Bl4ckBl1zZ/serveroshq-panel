'use client';

/** resources/js/components/workspace/shell/SidebarUpgrade.vue */
import { useState, useSyncExternalStore } from 'react';
import UpgradeCard from '@/ui/components/dash/UpgradeCard';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import type { SharedProps, Workspace } from '@/ui/types';

const DISMISS_DAYS = 7;

const noSubscription = () => () => {};

/** Dismissed in this browser in the last DISMISS_DAYS days. */
function dismissedRecently(key: string): boolean {
    try {
        const saved = window.localStorage.getItem(key);

        return saved !== null && Date.now() - Number(saved) < DISMISS_DAYS * 86_400_000;
    } catch {
        return false;
    }
}

export default function SidebarUpgrade() {
    const page = usePage<SharedProps & { workspace: Workspace }>();

    const storageKey = `sidebar-upgrade-dismissed:${page.props.workspace.id}`;

    // What the browser saved (read after hydration, as Vue's onMounted did), or dismissed just now.
    const savedDismissal = useSyncExternalStore(
        noSubscription,
        () => dismissedRecently(storageKey),
        () => false,
    );
    const [dismissedNow, setDismissedNow] = useState(false);

    function dismiss(): void {
        setDismissedNow(true);

        try {
            window.localStorage.setItem(storageKey, String(Date.now()));
        } catch {
            // private mode: dismissed for this visit
        }
    }

    const card = (() => {
        const billing = page.props.workspace.billing;
        const upgrade = page.props.upgrade;
        const canManage = page.props.workspaceAccess?.permissions.includes('manage-billing') ?? false;

        if (billing.selfHosted || !upgrade || !canManage) {
            return null;
        }

        if (!billing.onTrial && billing.plan !== null) {
            return null;
        }

        if (dismissedNow || savedDismissal) {
            return null;
        }

        const plan = billing.planLabel;
        const days = billing.trialDaysLeft ?? 0;
        const covers =
            plan && billing.machineLimit
                ? trans(billing.machineLimit === 1 ? ':plan covers 1 machine.' : ':plan covers up to :count machines.', { plan, count: String(billing.machineLimit) })
                : '';

        if (billing.onTrial) {
            const ends =
                days <= 0
                    ? trans('Your trial ends today.')
                    : days === 1
                      ? trans('Your trial ends tomorrow.')
                      : trans('Your trial ends in :count days.', {
                            count: String(days),
                        });

            return {
                title: plan ? trans('Upgrade to :plan', { plan }) : trans('Pick a plan'),
                description: [ends, covers].filter(Boolean).join(' '),
                href: upgrade.href,
            };
        }

        // No plan, but named: what the workspace is on covers this many machines, and a plan covers more.
        if (plan && covers) {
            return {
                title: trans('Upgrade to connect more'),
                description: covers,
                href: upgrade.href,
            };
        }

        return {
            title: trans('Pick a plan'),
            description: trans('Keep your monitors and alerts running.'),
            href: upgrade.href,
        };
    })();

    if (!card) {
        return null;
    }

    return (
        <div className="shrink-0 px-3 pb-3">
            <UpgradeCard title={card.title} description={card.description} actionLabel={trans('See plans')} href={card.href} onDismiss={dismiss} />
        </div>
    );
}
