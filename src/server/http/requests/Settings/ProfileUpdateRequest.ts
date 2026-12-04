/** App\Http\Requests\Settings\ProfileUpdateRequest: name and email on the profile page. */
import { currentPasswordRules } from '@/server/concerns/PasswordValidationRules';
import { profileRules } from '@/server/concerns/ProfileValidationRules';
import { lower, phpTrim } from '@/server/laravel/validation/support';
import type { User } from '@/server/models/User';
import { UniqueEmail } from '@/server/rules/UniqueEmail';
import { formRequest } from '../../FormRequest';

export const ProfileUpdateRequest = formRequest({
    prepare: (req) => {
        const input = req.input('email');
        if (typeof input !== 'string') return;

        const user = req.user<User>()!;
        const email = lower(phpTrim(input));
        req.merge({ email: email === lower(user.email) ? user.email : email });
    },

    rules: (req) => {
        const user = req.user<User>()!;

        const changing = req.input('email') !== user.email;
        const rules = profileRules(user.id);
        if (!changing) {
            rules.email = rules.email.filter((rule) => !(rule instanceof UniqueEmail));
        }

        return {
            ...rules,
            current_password: changing && user.password_set_at != null ? currentPasswordRules() : ['exclude'],
        };
    },

    messages: () => ({
        'current_password.required': 'Enter your password to change your email.',
    }),
});
