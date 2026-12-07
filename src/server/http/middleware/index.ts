/**
 * Middleware registry: PHP class name (as in routes.json `middleware_resolved`)
 * -> implementation. Unknown names resolve to a stub marked notPorted that
 * refuses the request with a 500 (listed by the registry status and port/stubs/http.md).
 *
 * To port one: write it under `middleware/framework` (Illuminate, Inertia) or
 * `middleware/app` (App\Http\Middleware) and add it to `registry` below.
 * Aliases from bootstrap/app.php (`auth`, `throttle`, `can`...) resolve too.
 */
import { Gate } from '@/server/auth/gate';
import { namedMiddleware, setMiddlewareResolver } from '../extensionHooks';
import { HttpException } from '../responses';
import { notPorted, type Middleware, type RouteDef } from '../types';
import { substituteBindings } from './SubstituteBindings';
import { addQueuedCookiesToResponse } from './framework/AddQueuedCookiesToResponse';
import { encryptCookies } from './framework/EncryptCookies';
import { handleCors } from './framework/HandleCors';
import { preventRequestForgery } from './framework/PreventRequestForgery';
import { preventRequestsDuringMaintenance } from './framework/PreventRequestsDuringMaintenance';
import { shareErrorsFromSession } from './framework/ShareErrorsFromSession';
import { startSession } from './framework/StartSession';
import { authenticate, authorize, ensureEmailIsVerified, redirectIfAuthenticated, requirePassword, validateSignature } from './framework/auth';
import { convertEmptyStringsToNull, ensureGetOnRedirect, trimStrings, trustProxies, validatePostSize } from './framework/globals';
import { throttlePerRoute } from './framework/ThrottleRequests';
import { sentinel } from './framework/Sentinel';
import { accountGuard, requirePasswordIfSet, staffTwoFactor } from './app/AccountGuard';
import { handleInertiaRequests, handleInstallerRequests } from './app/HandleInertiaRequests';
import { setLocale } from './app/SetLocale';
import { adminOnMainDomain, allowWorkspacePasskeys, handleAppearance, mcpCors, runPackageWebMiddleware, securityHeaders } from './app/simple';
import {
    authenticateApiKey,
    ensureInstalling,
    recordWorkspaceVisit,
    resolveCustomDomain,
    sendToCustomDomain,
    sendToInstaller,
} from './app/stubs';
import { trackViewAs } from './app/TrackViewAs';
import { authenticateScimToken } from '@/server/scim/Http/AuthenticateScimToken';
import { trustCloudflare } from './app/TrustCloudflare';
import { requireWorkspaceGoogleSignIn, requireWorkspaceTwoFactor } from './app/workspaceSignIn';
import { bindCustomDomainSession, redirectLegacyWorkspaceHost, resolveWorkspacePath, restoreCustomDomain } from './app/workspaceHosts';

/** bootstrap/app.php global middleware, in order (port/manifest/middleware.json `global`). */
export const GLOBAL_MIDDLEWARE = [
    'Inertia\\Middleware\\EnsureDeferredCallbacksRun',
    'App\\Http\\Middleware\\TrustCloudflare',
    'App\\Http\\Middleware\\SendToInstaller',
    'App\\Http\\Middleware\\RedirectLegacyWorkspaceHost',
    'App\\Http\\Middleware\\ResolveCustomDomain',
    'App\\Http\\Middleware\\ResolveWorkspacePath',
    'Illuminate\\Http\\Middleware\\ValidatePathEncoding',
    'Illuminate\\Foundation\\Http\\Middleware\\InvokeDeferredCallbacks',
    'Illuminate\\Http\\Middleware\\TrustProxies',
    'Illuminate\\Http\\Middleware\\HandleCors',
    'Illuminate\\Foundation\\Http\\Middleware\\PreventRequestsDuringMaintenance',
    'Illuminate\\Http\\Middleware\\ValidatePostSize',
    'Illuminate\\Foundation\\Http\\Middleware\\TrimStrings',
    'Illuminate\\Foundation\\Http\\Middleware\\ConvertEmptyStringsToNull',
    'Inertia\\Middleware\\EnsureGetOnRedirect',
    'Livewire\\Features\\SupportDisablingBackButtonCache\\DisableBackButtonCacheMiddleware',
];

/** bootstrap/app.php + framework aliases (port/manifest/middleware.json `aliases`). */
export const MIDDLEWARE_ALIASES: Record<string, string> = {
    auth: 'Illuminate\\Auth\\Middleware\\Authenticate',
    'auth.basic': 'Illuminate\\Auth\\Middleware\\AuthenticateWithBasicAuth',
    'auth.session': 'Illuminate\\Session\\Middleware\\AuthenticateSession',
    'cache.headers': 'Illuminate\\Http\\Middleware\\SetCacheHeaders',
    can: 'Illuminate\\Auth\\Middleware\\Authorize',
    guest: 'Illuminate\\Auth\\Middleware\\RedirectIfAuthenticated',
    'password.confirm': 'App\\Http\\Middleware\\RequirePasswordIfSet',
    precognitive: 'Illuminate\\Foundation\\Http\\Middleware\\HandlePrecognitiveRequests',
    signed: 'Illuminate\\Routing\\Middleware\\ValidateSignature',
    throttle: 'App\\Http\\Middleware\\ThrottlePerRoute',
    verified: 'Illuminate\\Auth\\Middleware\\EnsureEmailIsVerified',
    'inertia.encrypt': 'Inertia\\EncryptHistoryMiddleware',
};

const passThrough: Middleware = (req, next) => next(req);

/** Framework middleware with nothing to do in this runtime (not stubs: intentionally no-ops). */
const noOps = [
    // Deferred callbacks (defer()) run inline here.
    'Inertia\\Middleware\\EnsureDeferredCallbacksRun',
    'Illuminate\\Foundation\\Http\\Middleware\\InvokeDeferredCallbacks',
    // No Vite manifest preloading (the React app ships its own assets).
    'Illuminate\\Http\\Middleware\\AddLinkHeadersForPreloadedAssets',
    'Livewire\\Features\\SupportDisablingBackButtonCache\\DisableBackButtonCacheMiddleware',
    // URL parsing rejects malformed paths before the kernel runs.
    'Illuminate\\Http\\Middleware\\ValidatePathEncoding',
];

/** Laravel\Pulse\Http\Middleware\Authorize: Gate viewPulse or 403. */
const pulseAuthorize: Middleware = async (req, next) => {
    await Gate.authorize('viewPulse', req.user());
    return next(req);
};

export const registry: Record<string, Middleware> = {
    ...Object.fromEntries(noOps.map((n) => [n, passThrough])),
    'Illuminate\\Routing\\Middleware\\SubstituteBindings': substituteBindings,

    // Global
    'Illuminate\\Http\\Middleware\\TrustProxies': trustProxies,
    'Illuminate\\Http\\Middleware\\HandleCors': handleCors,
    'Illuminate\\Foundation\\Http\\Middleware\\PreventRequestsDuringMaintenance': preventRequestsDuringMaintenance,
    'Illuminate\\Foundation\\Http\\Middleware\\CheckForMaintenanceMode': preventRequestsDuringMaintenance,
    'Illuminate\\Http\\Middleware\\ValidatePostSize': validatePostSize,
    'Illuminate\\Foundation\\Http\\Middleware\\ValidatePostSize': validatePostSize,
    'Illuminate\\Foundation\\Http\\Middleware\\TrimStrings': trimStrings,
    'Illuminate\\Foundation\\Http\\Middleware\\ConvertEmptyStringsToNull': convertEmptyStringsToNull,
    'Inertia\\Middleware\\EnsureGetOnRedirect': ensureGetOnRedirect,

    // web group
    'Illuminate\\Cookie\\Middleware\\EncryptCookies': encryptCookies,
    'Illuminate\\Cookie\\Middleware\\AddQueuedCookiesToResponse': addQueuedCookiesToResponse,
    'Illuminate\\Session\\Middleware\\StartSession': startSession,
    'Illuminate\\View\\Middleware\\ShareErrorsFromSession': shareErrorsFromSession,
    'Illuminate\\Foundation\\Http\\Middleware\\PreventRequestForgery': preventRequestForgery,
    'Illuminate\\Foundation\\Http\\Middleware\\VerifyCsrfToken': preventRequestForgery,
    'Illuminate\\Foundation\\Http\\Middleware\\ValidateCsrfToken': preventRequestForgery,

    // Route middleware
    'Illuminate\\Auth\\Middleware\\Authenticate': authenticate,
    'Illuminate\\Auth\\Middleware\\RedirectIfAuthenticated': redirectIfAuthenticated,
    'Illuminate\\Auth\\Middleware\\EnsureEmailIsVerified': ensureEmailIsVerified,
    'Illuminate\\Auth\\Middleware\\RequirePassword': requirePassword,
    'Illuminate\\Auth\\Middleware\\Authorize': authorize,
    'Illuminate\\Routing\\Middleware\\ValidateSignature': validateSignature,
    'Illuminate\\Routing\\Middleware\\ThrottleRequests': throttlePerRoute,
    'Laravel\\Pulse\\Http\\Middleware\\Authorize': pulseAuthorize,
    'Laravel\\Sentinel\\Http\\Middleware\\SentinelMiddleware': sentinel,

    // App\Scim\Http
    'App\\Scim\\Http\\AuthenticateScimToken': authenticateScimToken,

    // App\Http\Middleware (27)
    'App\\Http\\Middleware\\AccountGuard': accountGuard,
    'App\\Http\\Middleware\\AdminOnMainDomain': adminOnMainDomain,
    'App\\Http\\Middleware\\AllowWorkspacePasskeys': allowWorkspacePasskeys,
    'App\\Http\\Middleware\\AuthenticateApiKey': authenticateApiKey,
    'App\\Http\\Middleware\\BindCustomDomainSession': bindCustomDomainSession,
    'App\\Http\\Middleware\\EnsureInstalling': ensureInstalling,
    'App\\Http\\Middleware\\HandleAppearance': handleAppearance,
    'App\\Http\\Middleware\\HandleInertiaRequests': handleInertiaRequests,
    'App\\Http\\Middleware\\HandleInstallerRequests': handleInstallerRequests,
    'App\\Http\\Middleware\\McpCors': mcpCors,
    'App\\Http\\Middleware\\RecordWorkspaceVisit': recordWorkspaceVisit,
    'App\\Http\\Middleware\\RedirectLegacyWorkspaceHost': redirectLegacyWorkspaceHost,
    'App\\Http\\Middleware\\RequirePasswordIfSet': requirePasswordIfSet,
    'App\\Http\\Middleware\\RequireWorkspaceGoogleSignIn': requireWorkspaceGoogleSignIn,
    'App\\Http\\Middleware\\RequireWorkspaceTwoFactor': requireWorkspaceTwoFactor,
    'App\\Http\\Middleware\\ResolveCustomDomain': resolveCustomDomain,
    'App\\Http\\Middleware\\ResolveWorkspacePath': resolveWorkspacePath,
    'App\\Http\\Middleware\\RestoreCustomDomain': restoreCustomDomain,
    'App\\Http\\Middleware\\RunPackageWebMiddleware': runPackageWebMiddleware,
    'App\\Http\\Middleware\\SecurityHeaders': securityHeaders,
    'App\\Http\\Middleware\\SendToCustomDomain': sendToCustomDomain,
    'App\\Http\\Middleware\\SendToInstaller': sendToInstaller,
    'App\\Http\\Middleware\\SetLocale': setLocale,
    'App\\Http\\Middleware\\StaffTwoFactor': staffTwoFactor,
    'App\\Http\\Middleware\\ThrottlePerRoute': throttlePerRoute,
    'App\\Http\\Middleware\\TrackViewAs': trackViewAs,
    'App\\Http\\Middleware\\TrustCloudflare': trustCloudflare,
};

const stubs = new Map<string, Middleware>();

export function resolveMiddleware(name: string): Middleware {
    const cls = MIDDLEWARE_ALIASES[name] ?? name;
    const found = registry[cls] ?? namedMiddleware(cls);
    if (found) return found;
    let stub = stubs.get(cls);
    if (!stub) {
        // Fail closed: an unknown name may be an auth or authorization gate, so the request must not pass unchecked.
        stub = notPorted(`middleware ${cls}`, (async () => {
            throw new HttpException(500, `Middleware [${cls}] is not available.`);
        }) as Middleware);
        stubs.set(cls, stub);
    }
    return stub;
}

// Package middleware named in extension slots resolve through the same registry.
setMiddlewareResolver(resolveMiddleware);

export function globalMiddleware(): string[] {
    return GLOBAL_MIDDLEWARE;
}

/** The route's stack, already expanded and priority-sorted by Laravel (route:list -vv). */
export function middlewarePriorityAware(def: RouteDef): string[] {
    return def.middlewareResolved;
}
