/**
 * The installed packages' UI entries (the client half of `vendor/serveroshq/*`). Each entry
 * calls `registerPackage()` from `@/ui/packageRegistry` when it is imported; `@/ui/extensions`
 * imports this list first, so the registrations are in place before any page, layout or
 * component reads them, on the server render and in the browser alike. Add one import per
 * package:
 *
 *   import '@serveroshq/acme/ui';
 *
 * No package is installed in this repo.
 */
export {};
