/**
 * App\Rules\NotDisposableEmail: refuses addresses at throwaway inboxes
 * (see ./DisposableEmail for how a domain is judged).
 */
import type { FailFn, ValidationRule } from '@/server/laravel/validation/CustomRules';
import { disposableEmail } from './DisposableEmail';

export class NotDisposableEmail implements ValidationRule {
    readonly ruleClass = 'App\\Rules\\NotDisposableEmail';

    async validate(_attribute: string, value: unknown, fail: FailFn): Promise<void> {
        if (typeof value === 'string' && (await disposableEmail().is(value))) {
            fail('Use an email address you keep. Temporary inboxes can’t be used for a ServerOS account.');
        }
    }
}
