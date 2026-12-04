/**
 * Laravel\Passkeys\Http\Responses (bound as singletons in PasskeysServiceProvider; the
 * app doesn't rebind them): JSON for fetch calls, otherwise redirects.
 */
import { back, redirect } from '@/server/http/redirect';
import type { Request } from '@/server/http/Request';
import { JsonResponse, type HttpResponse } from '@/server/http/responses';
import { config } from '@/server/laravel/config';
import type { Passkey } from '@/server/models/Passkey';

/** PasskeyLoginResponse: to the intended URL, else config('passkeys.redirect') (Fortify's home). */
export function passkeyLoginResponse(req: Request): HttpResponse {
    const fallback = String(config('passkeys.redirect', '/') ?? '/');
    if (req.wantsJson()) return new JsonResponse({ redirect: redirect().intended(fallback).getTargetUrl() }, 200);
    return redirect().intended(fallback);
}

/** PasskeyConfirmationResponse. */
export function passkeyConfirmationResponse(req: Request): HttpResponse {
    if (req.wantsJson()) return new JsonResponse({ redirect: redirect().intended().getTargetUrl() }, 200);
    return redirect().intended();
}

/** PasskeyRegistrationResponse (withPasskey). */
export function passkeyRegistrationResponse(req: Request, passkey: Passkey | null): HttpResponse {
    if (!req.wantsJson()) return back().with('status', 'passkey-registered');
    return new JsonResponse({ status: 'passkey-registered', ...(passkey ? { id: String(passkey.id), name: passkey.name } : {}) }, 200);
}

/** PasskeyDeletedResponse. */
export function passkeyDeletedResponse(req: Request): HttpResponse {
    if (req.wantsJson()) return new JsonResponse({ status: 'passkey-deleted' }, 200);
    return back().with('status', 'passkey-deleted');
}
