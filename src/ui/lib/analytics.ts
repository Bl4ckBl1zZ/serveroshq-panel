/**
 * resources/js/lib/analytics.ts: PostHog, only with the visitor's analytics consent
 * (lib/consent.ts), loaded on demand, every event scrubbed (lib/analyticsPrivacy.ts),
 * and in the panel all text and attributes masked. Without VITE_POSTHOG_KEY nothing
 * loads and track() / identify() do nothing.
 */
import type { PostHog } from 'posthog-js';
import { scrubEvent, scrubRequest } from '@/ui/lib/analyticsPrivacy';
import { clientEnv } from '@/ui/lib/clientEnv';
import { CONSENT_EVENT, hasConsent } from '@/ui/lib/consent';
import type { Consent } from '@/ui/lib/consent';

const key = (): string | undefined => clientEnv().VITE_POSTHOG_KEY;

let client: PostHog | null = null;
let loading: Promise<PostHog | null> | null = null;
const queued: [string, Record<string, unknown>][] = [];

async function start(): Promise<PostHog | null> {
    const KEY = key();
    if (!KEY) return null;
    if (client) {
        client.opt_in_capturing();
        return client;
    }
    loading ??= import('posthog-js').then(({ default: posthog }) => {
        // Consent can be withdrawn while the script loads.
        if (!hasConsent('analytics')) {
            loading = null;
            queued.length = 0;
            return null;
        }
        posthog.init(KEY, {
            api_host: clientEnv().VITE_POSTHOG_HOST ?? 'https://eu.i.posthog.com',
            ui_host: clientEnv().VITE_POSTHOG_UI_HOST ?? 'https://eu.posthog.com',
            capture_pageview: 'history_change',
            capture_pageleave: true,
            enable_heatmaps: true,
            person_profiles: 'identified_only',
            mask_all_text: source === 'panel',
            mask_all_element_attributes: source === 'panel',
            before_send: (event) => scrubEvent(event),
            session_recording: {
                maskAllInputs: true,
                maskTextSelector: source === 'panel' ? '*' : null,
                maskCapturedNetworkRequestFn: (request) => scrubRequest(request),
            },
        });
        posthog.register({ app: source });
        client = posthog;
        for (const [event, properties] of queued.splice(0)) {
            posthog.capture(event, properties);
        }
        return posthog;
    });

    return loading;
}

function stop(): void {
    queued.length = 0;
    if (!client) return;
    client.opt_out_capturing();
    client.reset();
}

let source: 'site' | 'panel' = 'site';

let listening = false;

export function initAnalytics(app: 'site' | 'panel'): void {
    source = app;
    if (!key() || typeof window === 'undefined') return;
    if (hasConsent('analytics')) void start();
    if (listening) return;
    listening = true;
    window.addEventListener(CONSENT_EVENT, (event) => {
        if ((event as CustomEvent<Consent>).detail.analytics) void start();
        else stop();
    });
}

export function track(event: string, properties: Record<string, unknown> = {}): void {
    if (!key() || !hasConsent('analytics')) return;
    if (client) client.capture(event, properties);
    else {
        queued.push([event, properties]);
        void start();
    }
}

export function identify(userId: number | string): void {
    if (!key() || !hasConsent('analytics')) return;
    void start().then((posthog) => posthog?.identify(String(userId)));
}
