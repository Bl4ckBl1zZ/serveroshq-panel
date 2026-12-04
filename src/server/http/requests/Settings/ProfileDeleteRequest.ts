/** App\Http\Requests\Settings\ProfileDeleteRequest: deleting your own account. */
import { currentPasswordRules } from '@/server/concerns/PasswordValidationRules';
import { Rule, type Rules } from '@/server/laravel/validation';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { formRequest } from '../../FormRequest';

/** ProfileDeleteRequest::sharedWorkspaces(): workspaces the user owns that other people are in. */
export async function sharedWorkspaces(user: User): Promise<string[]> {
    const names: string[] = [];
    const workspaces = await user
        .ownedWorkspaces()
        .whereHas('members', (q) => q.whereKeyNot(user.id))
        .orderBy('name')
        .get();
    for (const workspace of workspaces as Workspace[]) {
        names.push(workspace.name);
    }
    return names;
}

export const ProfileDeleteRequest = formRequest({
    rules: (req): Rules => {
        const user = req.user<User>()!;

        return user.password_set_at != null
            ? { password: currentPasswordRules() }
            : { confirmation: ['required', 'string', Rule.in([user.email])] };
    },

    messages: () => ({
        'confirmation.required': 'Type your email to confirm.',
        'confirmation.in': 'That doesn’t match your email.',
    }),

    after: (req) => [
        async (validator) => {
            const user = req.user<User>()!;
            const shared = await sharedWorkspaces(user);
            if (shared.length > 0) {
                validator.errors().add('account', 'You own ' + shared.join(', ') + ', which other people are in. Delete it, or ask us to hand it over, before you delete your account.');
            }
        },
    ],
});
