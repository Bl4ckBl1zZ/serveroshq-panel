/** App\Http\Controllers\Settings\NavLayoutController: PUT settings/appearance/navigation (nav-layout.update). */
import { Rule } from '@/server/laravel/validation';
import type { User } from '@/server/models/User';
import { NotAudited } from '@/server/support/Audit/AuditCoverage';
import { back } from '../../redirect';
import type { Handler } from '../../types';

export const LAYOUTS = ['top', 'sidebar'] as const;

export const audit = { __invoke: NotAudited('Personal: where your own dashboard shows its navigation') };

export const __invoke: Handler = async (req) => {
    const validated = await req.validate({
        layout: ['required', 'string', Rule.in([...LAYOUTS])],
    });

    await req
        .user<User>()!
        .forceFill({ nav_layout: validated.layout === 'sidebar' ? null : validated.layout })
        .save();

    return back();
};
