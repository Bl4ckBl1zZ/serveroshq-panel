/** App\Http\Requests\Settings\PasswordUpdateRequest: set or change the account password. */
import { currentPasswordRules, passwordRules } from '@/server/concerns/PasswordValidationRules';
import type { User } from '@/server/models/User';
import { formRequest } from '../../FormRequest';

export const PasswordUpdateRequest = formRequest({
    rules: (req) => ({
        current_password: (req.user<User>()?.password_set_at ?? null) === null ? ['nullable'] : currentPasswordRules(),
        password: passwordRules(),
    }),
});
