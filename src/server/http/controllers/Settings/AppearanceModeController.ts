import { appearanceModes } from '@/appearance';
import { __ } from '@/server/laravel/translator';
import { Rule } from '@/server/laravel/validation';
import type { User } from '@/server/models/User';
import { NotAudited } from '@/server/support/Audit/AuditCoverage';
import { saveAppearance } from '@/server/support/Theme/Appearance';
import { Impersonation } from '../../impersonation';
import { Inertia } from '../../inertia';
import { back } from '../../redirect';
import type { Handler } from '../../types';

export const audit = { __invoke: NotAudited('Personal: light, dark or system for your own dashboard') };

export const __invoke: Handler = async (req) => {
    const { mode } = await req.validate({ mode: ['required', 'string', Rule.in([...appearanceModes])] });
    if (Impersonation.active(req)) {
        Inertia.flash('toast', { type: 'error', message: __('You’re viewing as this person, so their appearance setting is left as it is.') });
        return back();
    }

    await saveAppearance(req.user<User>()!, mode as string);
    return back();
};
