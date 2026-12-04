/**
 * App\Http\Controllers\MailDiagnosticsController (app/Http/Controllers/MailDiagnosticsController.php):
 * a self-hosted install's admin sends themselves a test email.
 *
 *   test  POST  {workspace}/settings/mail/test  workspace.mail.test
 */
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { MailHealth } from '@/server/mail/MailHealth';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited } from '@/server/support/Audit/AuditCoverage';
import { Edition } from '@/server/support/Edition';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit = { test: Audited };

export const test: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>();
    abortUnless(user !== null && (await Edition.installAdmin(user, workspace)), 404);

    const error = await MailHealth.sendTest(user!);
    await Activity.record(workspace, 'panel.mail_test', user!.email, null, null, { failed: error !== null });
    if (error !== null) {
        throw ValidationException.withMessages({ mail: __('The test email wasn’t sent: :error', { error }) });
    }

    Inertia.flash('toast', { type: 'success', message: __('Test email sent to :email.', { email: user!.email }) });

    return back();
};
