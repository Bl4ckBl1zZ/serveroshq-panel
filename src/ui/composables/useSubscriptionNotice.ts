'use client';

/** resources/js/composables/useSubscriptionNotice.ts */
import { useSyncExternalStore } from 'react';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { workspacePath } from '@/ui/lib/workspaceRoute';
import type { SharedProps, Workspace } from '@/ui/types';

export type SubscriptionNotice = {
    text: string;
    action: string;
    choose: string | null;
    tone: 'calm' | 'urgent' | 'brand';
    dismissible: boolean;
    promo: { code: string; offer: string } | null;
    href?: string;
    external?: boolean;
    newTab?: boolean;
    image?: string | null;
    dismiss?: () => void;
    dismissLabel?: string;
};

const QUIET_UNTIL_DAYS = 7;

const URGENT_FROM_DAYS = 3;

// The Vue refs dismissedOn / creditHidden, as one external store.
let dismissedOn: Record<number, string> = {};
let creditHidden: Record<number, boolean> = {};
let version = 0;
const listeners = new Set<() => void>();

function changed(): void {
    version++;
    listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function today(): string {
    return new Date().toISOString().slice(0, 10);
}

function storageKey(workspaceId: number): string {
    return `subscription-notice-dismissed:${workspaceId}`;
}

function readDismissal(workspaceId: number): string | null {
    if (workspaceId in dismissedOn) return dismissedOn[workspaceId];
    try {
        return localStorage.getItem(storageKey(workspaceId));
    } catch {
        return null;
    }
}

function creditKey(workspaceId: number): string {
    return `cloud-credit-hidden:${workspaceId}`;
}

function isCreditHidden(workspaceId: number): boolean {
    if (workspaceId in creditHidden) return creditHidden[workspaceId];
    try {
        return localStorage.getItem(creditKey(workspaceId)) !== null;
    } catch {
        return false;
    }
}

function hideCredit(workspaceId: number): void {
    creditHidden = { ...creditHidden, [workspaceId]: true };
    try {
        localStorage.setItem(creditKey(workspaceId), today());
    } catch {
        // private mode: hidden for this visit
    }
    changed();
}

// A notice the server sends (workspaceNotice) can be hidden for a number of
// days. It's remembered in this browser by the notice's own key, so hiding it
// in one workspace hides it in the others on the same address too.
let noticeHiddenAt: Record<string, number> = {};

function noticeStorageKey(key: string): string {
    return `workspace-notice-hidden:${key}`;
}

function noticeHidden(key: string, days: number): boolean {
    let at = noticeHiddenAt[key];
    if (at === undefined) {
        try {
            at = Number(localStorage.getItem(noticeStorageKey(key))) || 0;
        } catch {
            at = 0;
        }
    }

    return at > 0 && Date.now() - at < days * 86_400_000;
}

function hideNotice(key: string): void {
    const at = Date.now();
    noticeHiddenAt = { ...noticeHiddenAt, [key]: at };
    try {
        localStorage.setItem(noticeStorageKey(key), String(at));
    } catch {
        // private mode: hidden for this visit
    }
    changed();
}

export function dismissSubscriptionNotice(workspaceId: number): void {
    dismissedOn = { ...dismissedOn, [workspaceId]: today() };
    try {
        localStorage.setItem(storageKey(workspaceId), today());
    } catch {
        // private mode: dismissed for this visit
    }
    changed();
}

/**
 * The notice above the workspace, or null (Vue returned a computed ref; this is the value).
 * Notices that the browser can dismiss (localStorage) show once the page is mounted, so the
 * server render and hydration agree.
 */
export function useSubscriptionNotice(): SubscriptionNotice | null {
    const page = usePage<SharedProps & { workspace: Workspace }>();
    const mounted = useMounted();
    useSyncExternalStore(
        subscribe,
        () => version,
        () => 0,
    );
    const promo = page.props.promo ?? null;

    const notice = page.props.workspaceNotice;
    const hideFor = notice?.dismiss ?? null;
    // One that can be hidden waits for the browser to say whether it is.
    if (notice && hideFor && !mounted) return null;
    if (notice && !(hideFor && noticeHidden(hideFor.key, hideFor.days))) {
        return {
            text: notice.text,
            action: notice.action,
            choose: null,
            tone: notice.tone ?? 'brand',
            dismissible: hideFor !== null,
            promo: null,
            href: notice.href,
            external: true,
            newTab: notice.newTab === true,
            image: notice.image ?? null,
            dismiss: hideFor ? () => hideNotice(hideFor.key) : undefined,
            dismissLabel: hideFor ? trans('Hide for :count days', { count: String(hideFor.days) }) : undefined,
        };
    }

    if (page.component === 'workspace/Billing') {
        return null;
    }

    const workspace = page.props.workspace;
    const billing = workspace?.billing;

    if (!billing || billing.selfHosted) {
        return null;
    }

    if (billing.graceUntil) {
        const until = new Date(billing.graceUntil).toLocaleDateString(mounted ? undefined : (page.props.locale ?? 'en'), { day: 'numeric', month: 'long' });

        return {
            text: trans("Your last payment didn't go through. Update your card by :until to keep monitors, alerts and workflows running.", { until: String(until) }),
            action: trans('Update payment'),
            choose: null,
            tone: 'urgent',
            dismissible: false,
            promo: null,
        };
    }

    if (billing.onTrial) {
        const days = billing.trialDaysLeft ?? 0;
        const plan = billing.planLabel ?? 'Pro';

        if (days > QUIET_UNTIL_DAYS) return null;

        if (days > URGENT_FROM_DAYS) {
            if (!mounted || readDismissal(workspace.id) === today()) return null;

            return {
                text: trans('Your :plan trial ends in :count days.', {
                    count: String(days),
                    plan,
                }),
                action: trans('Choose a plan'),
                choose: null,
                tone: 'calm',
                dismissible: true,
                promo: null,
            };
        }

        return {
            text: trans(days === 1 ? ':plan ends tomorrow. Choose a plan to keep your monitors and alerts running.' : ':plan ends in :count days. Choose a plan to keep your monitors and alerts running.', { count: String(days), plan }),
            action: days === 1 ? trans('Keep :plan', { plan }) : trans('Choose a plan'),
            choose: days === 1 ? billing.plan : null,
            tone: 'urgent',
            dismissible: false,
            promo,
        };
    }

    if (billing.plan === null && billing.planLabel === null) {
        return {
            text: trans("You don't have an active subscription."),
            action: trans('Subscribe'),
            choose: null,
            tone: 'urgent',
            dismissible: false,
            promo,
        };
    }

    const credit = page.props.cloudCredit;
    if (credit && !page.component.startsWith('workspace/Cloud') && mounted && !isCreditHidden(workspace.id)) {
        return {
            text: trans('Your plan comes with :amount off your first Cloud server.', { amount: credit }),
            action: trans('Get :amount off', { amount: credit }),
            choose: null,
            tone: 'urgent',
            dismissible: true,
            promo: null,
            href: workspacePath('/cloud?new'),
            dismiss: () => hideCredit(workspace.id),
        };
    }

    return null;
}
