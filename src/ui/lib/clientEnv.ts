/**
 * The build-time settings the Vue app read from `import.meta.env` (Vite's `VITE_*`
 * variables and `MODE`). Next reads the same variables on the server at render time
 * (app/[[...path]]/page.tsx, `clientEnvFromProcess()`) and PageRenderer hands them to
 * the browser before boot, so one .env serves both apps:
 *
 *   VITE_POSTHOG_KEY, VITE_POSTHOG_HOST, VITE_POSTHOG_UI_HOST   PostHog (lib/analytics.ts)
 *   VITE_SENTRY_DSN, VITE_SENTRY_RELEASE                        Sentry (lib/errorTracking.ts)
 */
import { requestScope } from './requestScope';

export interface ClientEnv {
    VITE_POSTHOG_KEY?: string;
    VITE_POSTHOG_HOST?: string;
    VITE_POSTHOG_UI_HOST?: string;
    VITE_SENTRY_DSN?: string;
    VITE_SENTRY_RELEASE?: string;
    /** import.meta.env.MODE: `production` for a build, `development` for the dev server. */
    MODE: string;
}

export const CLIENT_ENV_KEYS = ['VITE_POSTHOG_KEY', 'VITE_POSTHOG_HOST', 'VITE_POSTHOG_UI_HOST', 'VITE_SENTRY_DSN', 'VITE_SENTRY_RELEASE'] as const;

let current: ClientEnv = { MODE: process.env.NODE_ENV === 'production' ? 'production' : 'development' };

export function setClientEnv(env: ClientEnv): void {
    current = env;
}

/** import.meta.env for the browser half (on the server, the request's; see requestScope). */
export function clientEnv(): ClientEnv {
    return requestScope()?.env ?? current;
}

/** Server side: the same variables from process.env (empty ones left out, as Vite does). */
export function clientEnvFromProcess(source: Record<string, string | undefined> = process.env): ClientEnv {
    const env: ClientEnv = { MODE: source.NODE_ENV === 'production' ? 'production' : 'development' };
    for (const key of CLIENT_ENV_KEYS) {
        const value = source[key]?.replace(/^(['"])(.*)\1$/s, '$2');
        if (value) env[key] = value;
    }
    return env;
}
