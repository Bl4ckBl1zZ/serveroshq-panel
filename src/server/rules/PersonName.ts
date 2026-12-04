/**
 * App\Rules\PersonName: a person's name without a web address or email address
 * in it. Names turn up in emails ServerOS sends to other people, like
 * invitations, where mail apps would make one into a link.
 */
import { __ } from '@/server/laravel/translator';
import type { FailFn, ValidationRule } from '@/server/laravel/validation/CustomRules';
import { pregMatch } from '@/server/laravel/validation/pcre';

export class PersonName implements ValidationRule {
    static readonly LINK = '~(://|www\\.|@|[a-z0-9-]\\.[a-z]{2,}(?![a-z]))~i';
    readonly ruleClass = 'App\\Rules\\PersonName';

    validate(_attribute: string, value: unknown, fail: FailFn): void {
        if (typeof value === 'string' && pregMatch(PersonName.LINK, value)) {
            fail(__('Enter a name without a web address.'));
        }
    }
}
