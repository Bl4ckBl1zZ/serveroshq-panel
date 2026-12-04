/**
 * sentry/sentry-laravel's wiring (config/sentry.php, `Integration::handles($exceptions)` in
 * bootstrap/app.php) for the Node server and the worker: when SENTRY_LARAVEL_DSN (or
 * SENTRY_DSN) is set, @sentry/node starts with the config's release, environment and sample
 * rates, Scrub cleans every event and picks the traces, and every report() and every
 * unhandled 500 goes to Sentry, less what Laravel's handler never reports (`shouldReport`). Without a DSN the SDK is never loaded.
 *
 *   await startSentry();          // server boot and worker start (idempotent)
 *   captureUnhandled(error);      // the kernel's 500s (report() is wired by startSentry)
 */
import {
    AuthenticationException,
    AuthorizationException,
    HttpException,
    HttpResponseException,
    TokenMismatchException,
} from '@/server/http/responses';
import { config } from '@/server/laravel/config';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { reportUsing } from '@/server/log';
import { ModelNotFoundException } from '@/server/orm/Builder';
import { Scrub, type SentryEvent } from './Scrub';

/** Handler::$internalDontReport: what Laravel never reports (HTTP errors, validation, auth, missing models). */
const DONT_REPORT = [HttpException, HttpResponseException, AuthenticationException, AuthorizationException, TokenMismatchException, ValidationException, ModelNotFoundException];

export function shouldReport(error: unknown): boolean {
    return !DONT_REPORT.some((type) => error instanceof type);
}

type SentryNode = typeof import('@sentry/node');

// Next bundles the server more than once (proxy, route handler, pages): the SDK starts once
// per process (global), and each copy of the log module gets its own report() hook.
const KEY = Symbol.for('serveros.sentry');
const g = globalThis as unknown as Record<symbol, { started: Promise<SentryNode | null> | null; sdk: SentryNode | null } | undefined>;
const state = (g[KEY] ??= { started: null, sdk: null });

let unhook: (() => void) | null = null;

/** The options @sentry/node gets from config/sentry.php. */
export function sentryOptions(): Record<string, unknown> | null {
    const dsn = config('sentry.dsn');
    if (typeof dsn !== 'string' || dsn === '') return null;
    const traces = config('sentry.traces_sample_rate');
    const environment = config('sentry.environment') ?? config('app.env');
    return {
        dsn,
        release: config('sentry.release') ?? undefined,
        environment: typeof environment === 'string' ? environment : undefined,
        sampleRate: Number(config('sentry.sample_rate', 1.0) ?? 1.0),
        sendDefaultPii: config('sentry.send_default_pii') === true,
        maxRequestBodySize: 'never',
        includeLocalVariables: false,
        beforeSend: (event: SentryEvent) => Scrub.beforeSend(event),
        // Laravel only samples traces when a rate is set; the sampler then decides.
        ...(traces === null || traces === undefined
            ? {}
            : {
                  traceLifecycle: 'static',
                  ignoreTransactions: (config('sentry.ignore_transactions') as string[] | null) ?? [],
                  beforeSendTransaction: (event: SentryEvent) => Scrub.beforeSend(event),
                  tracesSampler: (context: { parentSampled?: boolean; name?: string }) => Scrub.tracesSampler(context),
              }),
    };
}

/** Start Sentry once per process when a DSN is configured; resolves to the SDK or null. */
export function startSentry(): Promise<SentryNode | null> {
    state.started ??= (async () => {
        const options = sentryOptions();
        if (options === null) return null;
        const Sentry = await import('@sentry/node');
        Sentry.init(options as Parameters<SentryNode['init']>[0]);
        state.sdk = Sentry;
        return Sentry;
    })().catch(() => null);
    return state.started.then((Sentry) => {
        if (Sentry !== null && unhook === null) {
            unhook = reportUsing((error) => {
                if (shouldReport(error)) Sentry.captureException(error);
            });
        }
        return Sentry;
    });
}

/** An exception the kernel turned into a 500 (Laravel's handler reports these). */
export function captureUnhandled(error: unknown): void {
    if (shouldReport(error)) state.sdk?.captureException(error);
}

/** Tests: forget the started SDK. */
export function resetSentry(): void {
    state.started = null;
    state.sdk = null;
    unhook?.();
    unhook = null;
}
