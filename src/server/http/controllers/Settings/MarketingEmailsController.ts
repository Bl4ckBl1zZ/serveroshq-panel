/** App\Http\Controllers\Settings\MarketingEmailsController: PUT settings/profile/marketing-emails (marketing-emails.update). */
import { MarketingEmails } from '@/server/mail/MarketingEmails';
import type { User } from '@/server/models/User';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited } from '@/server/support/Audit/AuditCoverage';
import { back } from '../../redirect';
import { abortUnless } from '../../responses';
import type { Handler } from '../../types';

export const audit = { __invoke: Audited };

export const __invoke: Handler = async (req) => {
    abortUnless(MarketingEmails.offered(), 404);

    const { on } = await req.validate({ on: ['required', 'boolean'] });

    if (!(await MarketingEmails.set(req.user<User>()!, on === true || on === 1 || on === '1', 'settings'))) {
        AuditContext.nothingChanged();
    }

    return back();
};
