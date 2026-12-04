/**
 * App\Http\Controllers\GitHubConnectionController (app/Http/Controllers/GitHubConnectionController.php):
 * connecting a workspace to GitHub through ServerOS's GitHub App, and disconnecting it.
 */
import { can, Gate } from '@/server/auth/gate';
import { now } from '@/server/laravel/clock';
import { DecryptException, decryptString, encryptString } from '@/server/laravel/encrypter';
import { Activity } from '@/server/models/Activity';
import type { GitHubInstallation } from '@/server/models/GitHubInstallation';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { isInt } from '@/server/support/Integrations/php';
import { Inertia, phpJsonEncode } from '../inertia';
import { back, redirect } from '../redirect';
import type { Request } from '../Request';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    destroy: Audited,
};

const STATE_TTL_SECONDS = 3600;

export const connect: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.forUser(req.user<User>()).authorize('manageMachines', workspace);
    abortUnless(await GitHubApp.enabled(), 404);

    const state = encryptString(phpJsonEncode({ workspace: workspace.id, user: req.user<User>()!.id, at: now().getTimestamp() }));
    req.session().put('github_connect_state', state);

    return Inertia.location(await GitHubApp.make().installUrl(state));
};

export const setup: Handler = async (req) => {
    abortUnless(await GitHubApp.enabled(), 404);

    const workspace = await workspaceFromState(req);
    if (workspace === null) {
        return redirect().route('workspaces.index').with('status', 'Connect GitHub from a workspace’s settings, so ServerOS knows which workspace it’s for.');
    }
    const backTo = `${workspace.url()}/settings/general`;

    if (req.queryParam('setup_action') === 'request') {
        Inertia.flash('toast', { type: 'success', message: 'Sent to your organisation’s owners to approve. Once they do, connect GitHub again.' });

        return redirect().away(backTo);
    }

    const installationId = Math.trunc(Number(req.queryParam('installation_id') ?? 0)) || 0;
    const code = String(req.queryParam('code') ?? '');
    const installer = installationId > 0 && code !== '' ? await GitHubApp.make().confirmInstaller(code, installationId) : null;
    if (installer === null) {
        Inertia.flash('toast', {
            type: 'error',
            message: 'GitHub didn’t confirm you manage that installation. An owner of the GitHub account, or an admin of every repository it shares, needs to connect it.',
        });

        return redirect().away(backTo);
    }
    const login = installer.login;

    await workspace.githubInstallations().updateOrCreate(
        { installation_id: installationId },
        { account_login: login, account_type: installer.type, repository_ids: installer.repository_ids, connected_by: req.user<User>()!.id },
    );
    await Activity.record(workspace, 'github.connected', login);
    Inertia.flash('toast', { type: 'success', message: `Connected GitHub (${login}). Its private repositories you shared can be deployed now.` });

    return redirect().away(backTo);
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const installation = req.routeParameter<GitHubInstallation>('installation');
    await Gate.forUser(req.user<User>()).authorize('manageMachines', workspace);
    abortUnless(installation.workspace_id === workspace.id, 404);

    await installation.delete();
    await Activity.record(workspace, 'github.disconnected', installation.account_login);
    Inertia.flash('toast', {
        type: 'success',
        message: `Disconnected ${installation.account_login}. To take the app off GitHub too, uninstall it in GitHub’s settings.`,
    });

    return back();
};

async function workspaceFromState(req: Request): Promise<Workspace | null> {
    const given = req.queryParam('state');
    // `$request->query('state') ?: $request->session()->pull(...)`: the session's is taken only without one.
    const raw = given !== null && given !== undefined && given !== '' && given !== '0' ? given : req.session().pull<unknown>('github_connect_state');
    let state: unknown;
    try {
        state = JSON.parse(decryptString(String(raw ?? '')));
    } catch (e) {
        if (e instanceof DecryptException || e instanceof SyntaxError) return null;
        throw e;
    }
    const user = req.user<User>();
    if (state === null || typeof state !== 'object' || Array.isArray(state)) return null;
    const s = state as Record<string, unknown>;
    if (!isInt(s.workspace ?? null) || (s.user ?? null) !== (user?.id ?? null) || now().getTimestamp() - (Math.trunc(Number(s.at ?? 0)) || 0) > STATE_TTL_SECONDS) {
        return null;
    }

    const workspace = await Workspace.query().find(s.workspace as number);

    return workspace !== null && (await can(user, 'manageMachines', workspace)) ? workspace : null;
}
