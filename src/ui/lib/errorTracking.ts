/**
 * resources/js/lib/errorTracking.ts: Sentry in the browser (@sentry/react in place of
 * @sentry/vue), loaded only when VITE_SENTRY_DSN is set. No user, cookies, headers,
 * bodies or query strings leave; messages are scrubbed of secrets and emails.
 */
import { clientEnv } from '@/ui/lib/clientEnv';

const PATTERNS: [RegExp, string][] = [
    [/\bBearer\s+[\w.~+/=-]+/gi, 'Bearer [filtered]'],
    [/((?:pass(?:word)?|secret|token|api[_-]?key|auth|cookie|session|dsn|signature)["']?\s*[:=]\s*["']?)[^\s"'&,;)}]+/gi, '$1[filtered]'],
    [/\b(?:sos[a-z]?_|sk_(?:live|test)_|whsec_|phc_|gh[pousr]_)[\w-]{8,}/g, '[filtered]'],
    [/[\w.%+-]+@[\w.-]+\.[a-z]{2,}/gi, '[email]'],
    [/\b[a-f0-9]{40,}\b/gi, '[filtered]'],
];

export function scrub(text: string): string {
    return PATTERNS.reduce((out, [pattern, mask]) => out.replace(pattern, mask), text);
}

const quiet = new Set(['HttpNetworkError', 'HttpCancelledError']);

let started = false;

/** initErrorTracking(app): Vue passed the app; React needs nothing (errors reach Sentry's global handlers). */
export function initErrorTracking(): void {
    const DSN = clientEnv().VITE_SENTRY_DSN;
    if (!DSN || typeof window === 'undefined' || started) {
        return;
    }
    started = true;

    void import('@sentry/react').then((Sentry) => {
        Sentry.init({
            dsn: DSN,
            environment: clientEnv().MODE,
            release: clientEnv().VITE_SENTRY_RELEASE,
            dataCollection: {
                userInfo: false,
                cookies: false,
                httpHeaders: false,
                httpBodies: [],
                urlQueryParams: false,
                stackFrameVariables: false,
            },
            tracesSampleRate: 0,
            denyUrls: [/cdn\.seline\.com/, /\/vendor\/seline\.js/],
            beforeSend(event) {
                if (event.exception?.values?.some((exception) => quiet.has(exception.type ?? ''))) {
                    return null;
                }
                event.message &&= scrub(event.message);
                for (const exception of event.exception?.values ?? []) {
                    exception.value &&= scrub(exception.value);
                }
                if (event.request?.url) {
                    event.request.url = event.request.url.split('?')[0];
                }
                delete event.user;

                return event;
            },
            beforeBreadcrumb(crumb) {
                crumb.message &&= scrub(crumb.message);
                if (typeof crumb.data?.url === 'string') {
                    crumb.data.url = crumb.data.url.split('?')[0];
                }

                return crumb;
            },
        });
    });
}
