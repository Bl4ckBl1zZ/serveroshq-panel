/**
 * Laravel\Passkeys\Exceptions\InvalidPasskeyException: a ValidationException on
 * `credential` with the (translated) message, so it answers 422 like any validation error.
 */
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation/ValidationException';

export const InvalidPasskeyException = {
    make(message = 'Unable to register passkey. Please try again.'): ValidationException {
        return ValidationException.withMessages({ credential: __(message) });
    },
};
