/** App\Http\Controllers\Settings\McpTermsController: POST settings/mcp-terms (mcp-terms.accept). */
import { now } from '@/server/laravel/clock';
import { AccountEvent } from '@/server/models/AccountEvent';
import type { User } from '@/server/models/User';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited } from '@/server/support/Audit/AuditCoverage';
import { back } from '../../redirect';
import type { Handler } from '../../types';

export const audit = { __invoke: Audited };

export const __invoke: Handler = async (req) => {
    await req.validate({ accepted: ['accepted'] });

    const user = req.user<User>()!;

    if (user.mcp_terms_accepted_at == null) {
        await user.forceFill({ mcp_terms_accepted_at: now() }).save();
        await AccountEvent.record(user, 'mcp_terms.accepted');
    } else {
        AuditContext.nothingChanged();
    }

    return back();
};
