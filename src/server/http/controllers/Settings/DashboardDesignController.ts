/** App\Http\Controllers\Settings\DashboardDesignController: PUT settings/appearance/dashboard (dashboard-design.update). */
import type { User } from '@/server/models/User';
import { NotAudited } from '@/server/support/Audit/AuditCoverage';
import { Rule } from '@/server/laravel/validation';
import { back } from '../../redirect';
import type { Handler } from '../../types';

export const audit = { __invoke: NotAudited('Personal: which design your own dashboard uses') };

/** The classic dashboard, and the new one that matches the website. Classic is stored as null. */
export const DESIGNS = ['classic', 'new'] as const;

export const __invoke: Handler = async (req) => {
    const { design } = await req.validate({ design: ['required', 'string', Rule.in([...DESIGNS])] });

    await req
        .user<User>()!
        .forceFill({ dashboard_design: design === 'classic' ? null : design })
        .save();

    return back();
};
