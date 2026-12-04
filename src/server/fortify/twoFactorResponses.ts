/**
 * Fortify's two-factor responses (vendor/laravel/fortify/src/Http/Responses), the
 * ones the app doesn't rebind:
 *
 * - statusResponse: TwoFactorEnabledResponse, TwoFactorDisabledResponse,
 *   TwoFactorConfirmedResponse, RecoveryCodesGeneratedResponse. JSON `""` (200), else
 *   back with `status` = the Fortify constant.
 * - failedTwoFactorLoginResponse: FailedTwoFactorLoginResponse. JSON throws a 422,
 *   else a redirect to the challenge with the error.
 */
import { back, toRoute } from '@/server/http/redirect';
import type { Request } from '@/server/http/Request';
import { JsonResponse, type HttpResponse } from '@/server/http/responses';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';

/** Laravel\Fortify\Fortify status constants. */
export const RECOVERY_CODES_GENERATED = 'recovery-codes-generated';
export const TWO_FACTOR_AUTHENTICATION_CONFIRMED = 'two-factor-authentication-confirmed';
export const TWO_FACTOR_AUTHENTICATION_DISABLED = 'two-factor-authentication-disabled';
export const TWO_FACTOR_AUTHENTICATION_ENABLED = 'two-factor-authentication-enabled';

export function statusResponse(req: Request, status: string): HttpResponse {
    return req.wantsJson() ? new JsonResponse('', 200) : back().with('status', status);
}

export function failedTwoFactorLoginResponse(req: Request): HttpResponse {
    const [key, message] = req.filled('recovery_code')
        ? ['recovery_code', __('The provided two factor recovery code was invalid.')]
        : ['code', __('The provided two factor authentication code was invalid.')];

    if (req.wantsJson()) {
        throw ValidationException.withMessages({ [key]: [message] });
    }

    return toRoute('two-factor.login').withErrors({ [key]: message });
}
