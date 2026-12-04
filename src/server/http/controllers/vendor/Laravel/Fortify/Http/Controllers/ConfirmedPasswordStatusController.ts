/**
 * Laravel\Fortify\Http\Controllers\ConfirmedPasswordStatusController: whether the
 * password was confirmed within `seconds` (default auth.password_timeout).
 */
import { JsonResponse } from '@/server/http/responses';
import type { Handler } from '@/server/http/types';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';

export const show: Handler = async (req) => {
    const lastConfirmation = Number(req.session().get('auth.password_confirmed_at', 0));

    const lastConfirmed = now().getTimestamp() - lastConfirmation;

    const confirmed = lastConfirmed < Number(req.input('seconds', config('auth.password_timeout', 900)));

    // array_filter() drops a null or 0 header.
    const retryAfter = confirmed ? lastConfirmed : null;

    return new JsonResponse({ confirmed }, 200, retryAfter ? { 'X-Retry-After': String(retryAfter) } : {});
};
