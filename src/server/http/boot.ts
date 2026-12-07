/**
 * One-time boot for the Next.js entry points (route handler, pages): .env,
 * the database connection, model registration, policies, the event bindings
 * (auth events reach the app's listeners) and the queue's job registry.
 * Safe to await on every request; the work runs once per process.
 */
import { connect } from '@/server/db';
import { loadEnvFiles } from '@/server/laravel/env';

const globalKey = Symbol.for('serveros.http.boot');
const g = globalThis as unknown as Record<symbol, Promise<void> | undefined>;

export function bootHttp(): Promise<void> {
    g[globalKey] ??= (async () => {
        loadEnvFiles();
        await import('@/server/models');
        await import('@/server/policies');
        await import('@/server/events');
        await import('@/server/queue/registries');
        // Binds IntegrationProviders, which Integration::integrationProvider() resolves.
        await import('@/server/support/Integrations/IntegrationProviders');
        // Extension packages' server entries (src/server/packages.ts).
        // The panel's own providers that register into the Extensions (src/server/providers).
        await import('@/server/providers');
        await import('@/server/packages');
        // Make the Extensions now, so the packages' boot callbacks run before config, commands or the schedule are read.
        (await import('@/server/support/Extensions/Extensions')).extensions();
        await connect();
        // sentry-laravel: errors go to Sentry when SENTRY_LARAVEL_DSN / SENTRY_DSN is set.
        const { startSentry } = await import('@/server/support/Sentry/SentryReporter');
        await startSentry();
    })().catch((e) => {
        g[globalKey] = undefined;
        throw e;
    });
    // Laravel Pulse's recorders (nothing when PULSE_ENABLED is off); bootPulse() runs once per
    // process, as there is one server module graph (src/server/runtime.ts).
    return g[globalKey]!.then(async () => {
        await (await import('@/server/support/Pulse/boot')).bootPulse({ http: true });
    });
}
