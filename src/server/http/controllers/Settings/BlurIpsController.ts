/** App\Http\Controllers\Settings\BlurIpsController: PUT settings/profile/blur-ips (blur-ips.update). */
import type { User } from '@/server/models/User';
import { NotAudited } from '@/server/support/Audit/AuditCoverage';
import { back } from '../../redirect';
import type { Handler } from '../../types';

export const audit = { __invoke: NotAudited('Personal: whether your own screen blurs IP addresses') };

export const __invoke: Handler = async (req) => {
    const { blur } = await req.validate({ blur: ['required', 'boolean'] });

    await req
        .user<User>()!
        .forceFill({ blur_ips: blur === true || blur === 1 || blur === '1' })
        .save();

    return back();
};
