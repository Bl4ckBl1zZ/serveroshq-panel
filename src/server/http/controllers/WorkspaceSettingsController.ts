/**
 * App\Http\Controllers\WorkspaceSettingsController (app/Http/Controllers/WorkspaceSettingsController.php):
 * the workspace's settings tabs (General, Security, Appearance, Profile) and their writes.
 *
 *   general              GET    {workspace}/settings/general        workspace/settings/General
 *   update               PATCH  {workspace}/settings/general        #[Audited]
 *   destroy              DELETE {workspace}/settings/workspace      #[Audited]
 *   security             GET    {workspace}/settings/security       workspace/settings/Security
 *   updateTwoFactor      PUT    {workspace}/settings/two-factor     #[Audited]
 *   updateLogo           POST   {workspace}/settings/logo           #[Audited]
 *   destroyLogo          DELETE {workspace}/settings/logo           #[Audited]
 *   appearance           GET    {workspace}/settings/appearance     workspace/settings/Appearance
 *   profile              GET    {workspace}/settings/profile        workspace/settings/Profile
 *   updateNotifications  PUT    {workspace}/settings/notifications  #[NotAudited]
 */
import { inertia, Inertia } from '@/server/http/inertia';
import type { Handler } from '@/server/http/types';
import type { Workspace } from '@/server/models/Workspace';
// security()
import { Gate } from '@/server/auth/gate';
import { SocialAccount } from '@/server/models/SocialAccount';
import type { User } from '@/server/models/User';
import { extensions } from '@/server/support/Extensions/Extensions';
import { props as securityProps } from './Settings/SecurityController';
import { props as emailDomainProps } from './WorkspaceEmailDomainController';
import { props as googleSignInProps } from './WorkspaceGoogleSignInController';
// the rest
import { route } from '@/server/http/router';
import { config } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { inspectFile } from '@/server/laravel/validation/files';
import { MailHealth } from '@/server/mail/MailHealth';
import { MarketingEmails } from '@/server/mail/MarketingEmails';
import { Activity } from '@/server/models/Activity';
import { ThemeShare } from '@/server/models/ThemeShare';
import { Storage } from '@/server/storage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Edition } from '@/server/support/Edition';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { PanelHealth } from '@/server/support/Health/PanelHealth';
import { AlertKinds } from '@/server/support/Monitors/AlertKinds';
import { PanelBackups } from '@/server/support/Updates/PanelBackups';
import { PanelUpdates } from '@/server/support/Updates/PanelUpdates';
import { back } from '../redirect';
import { DeleteWorkspaceRequest } from '../requests/DeleteWorkspaceRequest';
import { sharedWorkspaces } from '../requests/Settings/ProfileDeleteRequest';
import { UpdateWorkspaceRequest } from '../requests/UpdateWorkspaceRequest';
import { chatAccountProps } from './ChatAccountController';
import { canManage as canManageGitHubApp } from './GitHubAppSetupController';
import { visible as panelBackupsVisible } from './PanelBackupController';
import { props as registryProps } from './WorkspaceRegistryController';

export const audit: ControllerAudit = {
    destroy: Audited,
    update: Audited,
    updateTwoFactor: Audited,
    updateLogo: Audited,
    destroyLogo: Audited,
    updateNotifications: NotAudited('Personal: what you’re emailed; changes nothing for the team'),
};

/** PHP rawurlencode(). */
function rawurlencode(value: string): string {
    return encodeURIComponent(value).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

export const general: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;
    const gate = Gate.forUser(user);
    const canAlerts = await gate.allows('manageMachines', workspace);
    const githubEnabled = await GitHubApp.enabled();

    const github =
        canAlerts && (githubEnabled || Edition.selfHosted())
            ? (await workspace.githubInstallations().orderBy('account_login').get()).map((installation) => ({
                  id: installation.id,
                  account: installation.account_login,
                  organisation: installation.account_type === 'Organization',
                  repositories: installation.repository_ids == null ? null : (installation.repository_ids as unknown[]).length,
                  manageUrl:
                      installation.account_type === 'Organization'
                          ? `https://github.com/organizations/${rawurlencode(installation.account_login)}/settings/installations/${installation.installation_id}`
                          : `https://github.com/settings/installations/${installation.installation_id}`,
              }))
            : null;

    return inertia('workspace/settings/General', {
        workspace: await workspace.toPageProps(),
        canManageSettings: await gate.allows('manageSettings', workspace),
        canDelete: await gate.allows('delete', workspace),
        canManageAlerts: canAlerts,
        alerts: await AlertKinds.props(workspace, canAlerts),
        registries: canAlerts ? await registryProps(workspace) : null,
        github,
        githubSetup:
            Edition.selfHosted() && canAlerts
                ? { ready: githubEnabled, canSetUp: await canManageGitHubApp(user, workspace), fromEnvironment: GitHubApp.fromEnvironment() }
                : null,
        panelUpdate: async () => ((await Edition.installAdmin(user, workspace)) ? await PanelUpdates.props() : null),
        mailHealth: async () => ((await Edition.installAdmin(user, workspace)) ? await MailHealth.props() : null),
        panelBackups: async () => ((await panelBackupsVisible(req, workspace)) ? await PanelBackups.props() : null),
        panelHealth: async () => ((await Edition.installAdmin(user, workspace)) ? await PanelHealth.props(req.prefetch()) : null),
    });
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await DeleteWorkspaceRequest.resolve(req);
    const name = workspace.name;
    const logo = workspace.logo_path;
    const shares = (await ThemeShare.query().where('workspace_id', workspace.id).pluck<string>('token')).map(String);

    await Activity.record(workspace, 'workspace.delete', name);
    await workspace.delete();

    const disk = Storage.disk('public');
    if (logo != null) await disk.delete(logo);
    await disk.deleteDirectory(`workspace-themes/${workspace.id}`);
    for (const token of shares) await disk.deleteDirectory(`theme-shares/${token}`);

    Inertia.flash('toast', { type: 'success', message: `Deleted ${name}.` });

    return Inertia.location(String(config('app.url') ?? '').replace(/\/+$/, '') + route('workspaces.index', {}, false));
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const data = await UpdateWorkspaceRequest.resolve(req);
    const before = workspace.name;
    await workspace.update(data);

    if (workspace.wasChanged('name')) {
        await Activity.record(workspace, 'workspace.rename', workspace.name, null, null, { from: before });
    } else {
        AuditContext.nothingChanged();
    }

    Inertia.flash('toast', { type: 'success', message: 'Workspace updated.' });

    return back();
};

/** security(TwoFactorAuthenticationRequest): that request has no rules; SecurityController::props checks its state. */
export const security: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const canManage = await Gate.forUser(req.user<User>()).allows('manageSettings', workspace);

    const withoutTwoFactor = canManage
        ? ((await workspace.members().withCount('passkeys').orderBy('name').get()) as (User & { passkeys_count: number })[])
              .filter((member) => member.two_factor_confirmed_at == null && Number(member.passkeys_count) === 0)
              .map((member) => ({ id: member.id, name: member.name, email: member.email }))
        : [];

    return inertia('workspace/settings/Security', {
        ...(await securityProps(req)),
        workspace: await workspace.toPageProps(),
        canManageSettings: canManage,
        requireTwoFactor: workspace.require_two_factor,
        emailDomains: canManage && workspace.hasGoogleTeamAccess() ? await emailDomainProps(workspace) : null,
        googleSignIn: canManage && SocialAccount.enabled().includes('google') ? await googleSignInProps(req, workspace) : null,
        withoutTwoFactor,
        ...(await extensions().pagePropsFor('workspace/settings/Security', req, workspace)),
    });
};

export const appearance: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    return inertia('workspace/settings/Appearance', {
        workspace: await workspace.toPageProps(),
    });
};

export const updateTwoFactor: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;
    await Gate.forUser(user).authorize('manageSettings', workspace);
    const data = await req.validate({ require: ['required', 'boolean'] });
    const require = data.require === true || data.require === 1 || data.require === '1' || data.require === 'true' || data.require === 'on' || data.require === 'yes';

    if (require) {
        // (clone $workspace)->forceFill(['require_two_factor' => true])->satisfiesTwoFactor($user, $request)
        const probe = workspace.replicate();
        probe.forceFill({ id: workspace.id, require_two_factor: true });
        if (!(await probe.satisfiesTwoFactor(user, req))) {
            throw ValidationException.withMessages({
                require: (await user.passkeys().exists())
                    ? 'Confirm it’s you with your passkey first, or set up two-factor sign-in on your own account.'
                    : 'Set up two-factor sign-in or a passkey on your own account first.',
            });
        }
    }

    await workspace.forceFill({ require_two_factor: require }).save();
    await Activity.record(workspace, require ? 'security.two_factor_on' : 'security.two_factor_off');

    Inertia.flash('toast', { type: 'success', message: require ? 'Two-factor sign-in is now required.' : 'Two-factor sign-in is no longer required.' });

    return back();
};

export const updateLogo: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.forUser(req.user<User>()).authorize('manageSettings', workspace);

    await req.validate({
        logo: ['required', 'image', 'mimes:png,jpg,jpeg,webp,gif', 'max:5120', 'dimensions:max_width=8000,max_height=8000'],
    });

    const previous = workspace.logo_path;
    const file = req.file('logo')!;
    // UploadedFile::store('workspace-logos', 'public'): Str::random(40) plus the extension guessed from the content.
    const extension = (await inspectFile(file)).extension;
    const path = await Storage.disk('public').putFileAs('workspace-logos', file, Str.random(40) + (extension ? `.${extension}` : ''));

    await workspace.forceFill({ logo_path: path }).save();

    if (previous != null) await Storage.disk('public').delete(previous);
    await Activity.record(workspace, 'workspace.logo');

    Inertia.flash('toast', { type: 'success', message: 'Logo updated.' });

    return back();
};

export const destroyLogo: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.forUser(req.user<User>()).authorize('manageSettings', workspace);

    if (workspace.logo_path != null) {
        await Storage.disk('public').delete(workspace.logo_path);
        await workspace.forceFill({ logo_path: null }).save();
        await Activity.record(workspace, 'workspace.logo_remove');
    } else {
        AuditContext.nothingChanged();
    }

    return back();
};

export const profile: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;
    const member = await workspace.members().withPivot('role', 'alert_emails', 'weekly_summary').whereKey(user.id).first();
    const pivot = (member?.getRelation('pivot') as { getAttribute(key: string): unknown } | null | undefined) ?? null;
    const role = pivot?.getAttribute('role') ?? null;
    const weekly = pivot?.getAttribute('weekly_summary') ?? null;

    const goes = (
        await user
            .ownedWorkspaces()
            .whereDoesntHave('members', (q) => q.whereKeyNot(user.id))
            .orderBy('name')
            .pluck<string>('name')
    ).map(String);

    return inertia('workspace/settings/Profile', {
        workspace: await workspace.toPageProps(),
        notifications: {
            alertEmails: pivot?.getAttribute('alert_emails') ?? 'all',
            weeklySummary: weekly === null || weekly === undefined ? true : Boolean(Number(weekly)),
            getsAlerts: role === 'owner' || role === 'admin',
        },
        chatAccounts: await chatAccountProps(workspace, user),
        mustVerifyEmail: true,
        status: req.session().get('status', null),
        marketingEmails: MarketingEmails.offered() ? user.marketing_emails_at != null : null,
        deleteAccount: {
            hasPassword: user.password_set_at != null,
            email: user.email,
            goes,
            blocking: await sharedWorkspaces(user),
            support: String(config('mail.support.address') ?? ''),
        },
    });
};

export const updateNotifications: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const data = await req.validate({
        alert_emails: ['required', Rule.in(['all', 'problems', 'none'])],
        weekly_summary: ['required', 'boolean'],
    });

    await workspace.members().updateExistingPivot(req.user<User>()!.id, {
        alert_emails: data.alert_emails,
        weekly_summary: data.weekly_summary,
    });

    return back();
};
