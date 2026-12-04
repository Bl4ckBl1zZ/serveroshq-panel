/** App\Http\Controllers\Settings\AvatarController: the profile picture (profile.avatar.update / destroy). */
import { Str } from '@/server/laravel/str';
import { inspectFile } from '@/server/laravel/validation/files';
import { AccountEvent } from '@/server/models/AccountEvent';
import type { User } from '@/server/models/User';
import { Storage } from '@/server/storage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited } from '@/server/support/Audit/AuditCoverage';
import { Inertia } from '../../inertia';
import { back } from '../../redirect';
import type { Handler } from '../../types';

export const audit = { update: Audited, destroy: Audited };

export const update: Handler = async (req) => {
    await req.validate({
        avatar: ['required', 'image', 'mimes:png,jpg,jpeg,webp,gif', 'max:5120', 'dimensions:max_width=8000,max_height=8000'],
    });

    const user = req.user<User>()!;
    const previous = user.avatar_path;

    // UploadedFile::store('avatars', 'public'): hashName() is Str::random(40) plus the extension guessed from the content.
    const file = req.file('avatar')!;
    const extension = (await inspectFile(file)).extension;
    const stored = await Storage.disk('public').putFileAs('avatars', file, Str.random(40) + (extension ? `.${extension}` : ''));

    await user.forceFill({ avatar_path: stored }).save();

    if (previous != null) {
        await Storage.disk('public').delete(previous);
    }
    await AccountEvent.record(user, 'avatar.changed');

    Inertia.flash('toast', { type: 'success', message: 'Profile picture updated.' });

    return back();
};

export const destroy: Handler = async (req) => {
    const user = req.user<User>()!;

    if (user.avatar_path != null) {
        await Storage.disk('public').delete(user.avatar_path);
        await user.forceFill({ avatar_path: null }).save();
        await AccountEvent.record(user, 'avatar.removed');
    } else {
        AuditContext.nothingChanged();
    }

    return back();
};
