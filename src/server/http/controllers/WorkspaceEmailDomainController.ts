/**
 * App\Http\Controllers\WorkspaceEmailDomainController (app/Http/Controllers/WorkspaceEmailDomainController.php):
 * the mail domains a workspace verifies with a TXT record (Pro and Scale).
 *
 *   store    POST   {workspace}/settings/email-domains                      #[Audited]
 *   check    POST   {workspace}/settings/email-domains/{emailDomain}/check  #[Audited]
 *   destroy  DELETE {workspace}/settings/email-domains/{emailDomain}        #[Audited]
 *
 * `props(workspace)` feeds the workspace security settings page.
 */
import { Gate } from '@/server/auth/gate';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceEmailDomain } from '@/server/models/WorkspaceEmailDomain';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { EmailDomainVerifier, emailDomainVerifier } from '@/server/support/Auth/EmailDomainVerifier';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited, check: Audited, destroy: Audited };

export async function props(workspace: Workspace): Promise<{ available: boolean; domains: ReturnType<WorkspaceEmailDomain['toPageProps']>[] }> {
    return {
        available: workspace.hasGoogleTeamAccess(),
        domains: ((await workspace.emailDomains().get()) as WorkspaceEmailDomain[]).map((domain) => domain.toPageProps()),
    };
}

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await authorizeChange(workspace);
    await req.validate({ domain: ['required', 'string', 'max:255'] });

    const domain = EmailDomainVerifier.normalize(String(req.input('domain') ?? ''));
    if (domain === null) {
        throw ValidationException.withMessages({ domain: 'That doesn’t look like a domain. Try something like acme.com.' });
    }
    const problem = await EmailDomainVerifier.problemWith(workspace, domain);
    if (problem !== null) {
        throw ValidationException.withMessages({ domain: problem });
    }

    await workspace.emailDomains().create({ domain });
    await Activity.record(workspace, 'email_domain.add', domain);
    Inertia.flash('toast', { type: 'success', message: `Added ${domain}. Add the TXT record, then check it.` });

    return back();
};

export const check: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const emailDomain = req.routeParameter<WorkspaceEmailDomain>('emailDomain');
    await authorizeChange(workspace);
    abortUnless(emailDomain.workspace_id === workspace.id, 404);

    const result = await emailDomainVerifier().check(emailDomain);
    if (!AuditContext.recorded()) {
        AuditContext.nothingChanged();
    }

    Inertia.flash(
        'toast',
        result === 'verified'
            ? { type: 'success', message: `${emailDomain.domain} is verified.` }
            : result === 'taken'
              ? { type: 'error', message: `Another workspace has already verified ${emailDomain.domain}.` }
              : result === 'no-answer'
                ? { type: 'error', message: 'DNS didn’t answer. Try again in a minute.' }
                : { type: 'error', message: 'No TXT record yet. DNS changes can take a few minutes to show up.' },
    );

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const emailDomain = req.routeParameter<WorkspaceEmailDomain>('emailDomain');
    await Gate.authorize('manageSettings', workspace);
    abortUnless(emailDomain.workspace_id === workspace.id, 404);

    if (workspace.require_google_sign_in && emailDomain.isVerified() && (await workspace.emailDomains().whereNotNull('verified_at').count()) === 1) {
        throw ValidationException.withMessages({ domain: 'Turn off Require Google sign-in first. Without a verified domain, only the owner could get in.' });
    }
    if (workspace.require_sso && emailDomain.isVerified() && (await workspace.emailDomains().whereNotNull('verified_at').count()) === 1) {
        throw ValidationException.withMessages({ domain: 'Turn off Require SSO first. Without a verified domain, only the owner could get in.' });
    }

    await emailDomain.delete();
    await Activity.record(workspace, 'email_domain.remove', emailDomain.domain);

    return back();
};

async function authorizeChange(workspace: Workspace): Promise<void> {
    await Gate.authorize('manageSettings', workspace);
    if (!workspace.hasGoogleTeamAccess()) {
        throw ValidationException.withMessages({ domain: 'Verified domains need a plan. Choose one first.' });
    }
}
