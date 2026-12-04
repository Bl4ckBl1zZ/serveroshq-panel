/**
 * App\Support\Sentry\Scrub (app/Support/Sentry/Scrub.php): what leaves for Sentry. Request
 * data and the user are dropped; exceptions, messages, breadcrumbs and extra have secrets,
 * emails and SQL values masked. Works on the Sentry JavaScript SDK's event shape, for
 * `beforeSend` / `beforeSendTransaction` / `tracesSampler` (config/sentry.php).
 */
import { config } from '@/server/laravel/config';

const MASK = '[filtered]';

const PATTERNS: [RegExp, string][] = [
    [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${MASK}`],
    [/((?:pass(?:word)?|passwd|secret|token|api[_-]?key|auth(?:orization)?|cookie|session|dsn|private[_-]?key|signature)["']?\s*[:=]\s*["']?)[^\s"'&,;)}]+/gi, `$1${MASK}`],
    [/\b(?:sos[a-z]?_|sosd_|sk_(?:live|test)_|whsec_|re_|phc_|sntry[su]_|gh[pousr]_|xox[abp]-)[A-Za-z0-9_-]{8,}/g, MASK],
    [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, MASK],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----/gs, MASK],
    [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'],
    [/\b[a-f0-9]{40,}\b/gi, MASK],
];

/** The parts of a Sentry event Scrub reads and writes. */
export interface SentryEvent {
    request?: { method?: string; url?: string; [key: string]: unknown };
    user?: unknown;
    exception?: { values?: { value?: string; [key: string]: unknown }[] };
    message?: string;
    logentry?: { message?: string; formatted?: string; params?: unknown[] };
    breadcrumbs?: { level?: string; type?: string; category?: string; message?: string; data?: Record<string, unknown>; timestamp?: number }[];
    extra?: Record<string, unknown>;
    [key: string]: unknown;
}

function sqlValues(sql: string): string {
    return sql.replace(/'(?:[^'\\]|\\.|'')*'/g, '?').replace(/(?<![\w$."])\b\d+(?:\.\d+)?\b/g, '?');
}

function values(input: Record<string, unknown> | unknown[]): Record<string, unknown> | unknown[] {
    const list = Array.isArray(input);
    const clean: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
        if (!list && /pass|secret|token|key|auth|cookie|session|dsn|signature|bindings/i.test(key)) clean[key] = MASK;
        else if (typeof value === 'string') clean[key] = Scrub.text(value);
        else if (value !== null && typeof value === 'object') clean[key] = values(value as Record<string, unknown>);
        else clean[key] = value;
    }
    return list ? Object.values(clean) : clean;
}

export const Scrub = {
    beforeSend<E extends SentryEvent>(event: E): E {
        const request = event.request ?? {};
        const kept: { method?: string; url?: string } = {};
        if (request.method) kept.method = request.method;
        if (request.url) kept.url = String(request.url).split('?')[0];
        event.request = kept;
        event.user = undefined;

        for (const exception of event.exception?.values ?? []) {
            if (typeof exception.value === 'string') exception.value = Scrub.text(exception.value);
        }

        if (typeof event.message === 'string') event.message = Scrub.text(event.message);
        if (event.logentry) {
            event.logentry = {
                message: event.logentry.message === undefined ? undefined : Scrub.text(event.logentry.message),
                params: [],
                formatted: event.logentry.formatted === undefined ? undefined : Scrub.text(event.logentry.formatted),
            };
        }

        if (event.breadcrumbs) {
            event.breadcrumbs = event.breadcrumbs.map((crumb) => ({
                level: crumb.level,
                type: crumb.type,
                category: crumb.category,
                message: crumb.message === undefined || crumb.message === null ? crumb.message : Scrub.text(crumb.message),
                data: values(crumb.data ?? {}) as Record<string, unknown>,
                timestamp: crumb.timestamp,
            }));
        }

        event.extra = values(event.extra ?? {}) as Record<string, unknown>;

        return event;
    },

    tracesSampler(context: { parentSampled?: boolean; name?: string }): number {
        if (context.parentSampled !== undefined) return context.parentSampled ? 1.0 : 0.0;
        if (context.name === '/assistant' || context.name === '/ask') return 1.0;
        return Number(config('sentry.traces_sample_rate', 0.0) ?? 0);
    },

    text(input: string): string {
        let text = input.replace(/(SQL: )(.*)\)$/s, (_m, head: string, sql: string) => `${head}${sqlValues(sql)})`);
        for (const [pattern, replacement] of PATTERNS) text = text.replace(pattern, replacement);
        return text;
    },
};
