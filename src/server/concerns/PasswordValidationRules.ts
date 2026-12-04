/**
 * App\Concerns\PasswordValidationRules (app/Concerns/PasswordValidationRules.php).
 * PHP's trait methods are plain functions here.
 */
import { Password, type RuleItem } from '@/server/laravel/validation';

/** passwordRules(). Long enough for any password manager; bcrypt only reads the first 72 bytes anyway. */
export function passwordRules(): RuleItem[] {
    return ['required', 'string', 'max:128', Password.default(), 'confirmed'];
}

/** currentPasswordRules(). */
export function currentPasswordRules(): RuleItem[] {
    return ['required', 'string', 'current_password'];
}
