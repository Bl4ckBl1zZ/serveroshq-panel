/**
 * The installed packages' server entries (the server half of the extensions seam,
 * docs/extensions.md). Each entry registers when it is imported: `onExtensionsBoot()` for
 * the Extensions registrations, `app.bind()` for the container-bound parts (Entitlements,
 * Billing and the rest). The web server, the worker and the console import this list once
 * per process, after the models and before the first request, job or command. Add one
 * import per package:
 *
 *   import '@serveroshq/acme/server';
 *
 * No package is installed in this repo.
 */
export {};
