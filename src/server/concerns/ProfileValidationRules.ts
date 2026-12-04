/**
 * App\Concerns\ProfileValidationRules (app/Concerns/ProfileValidationRules.php).
 * PHP's trait methods are plain functions here.
 */
import type { RuleItem } from '@/server/laravel/validation';
import { NotDisposableEmail } from '@/server/rules/NotDisposableEmail';
import { PersonName } from '@/server/rules/PersonName';
import { UniqueEmail } from '@/server/rules/UniqueEmail';

/** profileRules($userId). */
export function profileRules(userId: number | null = null): Record<string, RuleItem[]> {
    return {
        name: nameRules(),
        email: emailRules(userId),
    };
}

/** nameRules(). */
export function nameRules(): RuleItem[] {
    return ['required', 'string', 'max:255', new PersonName()];
}

/** emailRules($userId). */
export function emailRules(userId: number | null = null): RuleItem[] {
    return ['required', 'string', 'email', 'max:255', new NotDisposableEmail(), new UniqueEmail(userId)];
}
