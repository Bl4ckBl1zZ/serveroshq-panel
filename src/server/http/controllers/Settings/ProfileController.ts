/**
 * App\Http\Controllers\Settings\ProfileController: the profile page (profile.edit),
 * name and email (profile.update) and deleting the account (profile.destroy).
 */
import { Auth } from '@/server/auth';
import { config } from '@/server/laravel/config';
import { __ } from '@/server/laravel/translator';
import { report } from '@/server/log';
import { AccountEvent } from '@/server/models/AccountEvent';
import type { User } from '@/server/models/User';
import { Notification } from '@/server/notifications';
import { EmailChanged } from '@/server/notifications/EmailChanged';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited } from '@/server/support/Audit/AuditCoverage';
import { Inertia, inertia } from '../../inertia';
import { toRoute } from '../../redirect';
import { ProfileDeleteRequest } from '../../requests/Settings/ProfileDeleteRequest';
import { ProfileUpdateRequest } from '../../requests/Settings/ProfileUpdateRequest';
import type { Handler } from '../../types';

export const audit = { update: Audited, destroy: Audited };

export const edit: Handler = async (req) => {
    return inertia('settings/Profile', {
        // App\Models\User implements MustVerifyEmail.
        mustVerifyEmail: true,
        hasPassword: req.user<User>()!.password_set_at != null,
        status: req.session().get('status', null),
    });
};

export const update: Handler = async (req) => {
    const validated = await ProfileUpdateRequest.resolve(req);
    const user = req.user<User>()!;
    // $request->safe()->only(['name', 'email'])
    user.fill(Object.fromEntries(['name', 'email'].filter((key) => key in validated).map((key) => [key, validated[key]])));

    if (user.isDirty('email')) {
        user.email_verified_at = null;
    }

    await user.save();

    if (user.wasChanged('name')) {
        await AccountEvent.record(user, 'name.changed', { name: user.name });
    }
    if (user.wasChanged('email')) {
        const previous = user.getPrevious()['email'] ?? null;
        await AccountEvent.record(user, 'email.changed', { email: user.email, from: previous });
        if (typeof previous === 'string' && previous !== '') {
            // rescue(): a failed send is reported, never thrown.
            try {
                await Notification.route('mail', previous).notify(new EmailChanged(user.name, user.email));
            } catch (e) {
                report(e);
            }
        }
    }
    if (!user.wasChanged(['name', 'email'])) {
        AuditContext.nothingChanged();
    }

    Inertia.flash('toast', { type: 'success', message: __('Profile updated.') });

    return toRoute('profile.edit');
};

export const destroy: Handler = async (req) => {
    await ProfileDeleteRequest.resolve(req);
    const user = req.user<User>()!;
    await AccountEvent.record(user, 'account.deleted');

    await Auth.logout();

    await user.delete();

    await req.session().invalidate();
    req.session().regenerateToken();

    Inertia.flash('toast', { type: 'success', message: 'Your account is deleted.' });

    return Inertia.location(String(config('app.url') ?? '').replace(/\/+$/, '') + '/');
};
