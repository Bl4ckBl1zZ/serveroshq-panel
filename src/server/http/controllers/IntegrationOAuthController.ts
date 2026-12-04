/**
 * App\Http\Controllers\IntegrationOAuthController (app/Http/Controllers/IntegrationOAuthController.php):
 * connects an account by signing in at the provider (Slack, and any ConnectsWithOAuth provider).
 *
 *   redirect  GET  {workspace}/integrations/oauth/{provider}   workspace.integrations.oauth
 *   callback  GET  integrations/oauth/{provider}/callback      integrations.oauth.callback
 *
 * The state is Crypt::encryptString of {w, u, p, at, n}, good for 30 minutes.
 */
import { can } from '@/server/auth/gate';
import { Gate } from '@/server/auth/gate';
import { now } from '@/server/laravel/clock';
import { DecryptException, decryptString, encryptString } from '@/server/laravel/encrypter';
import { Str } from '@/server/laravel/str';
import { __ } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { connectsWithOAuth } from '@/server/support/Integrations/ConnectsWithOAuth';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { IntegrationProviders } from '@/server/support/Integrations/IntegrationProviders';
import { isInt, mbSubstr } from '@/server/support/Integrations/php';
import { Inertia, phpJsonEncode } from '../inertia';
import type { Request } from '../Request';
import { redirect } from '../redirect';
import { abortIf, abortUnless } from '../responses';
import type { Handler } from '../types';

const STATE_SECONDS = 1800;

export const redirectTo: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const provider = String(req.routeParameter<string>('provider'));
    await Gate.authorize('manageMachines', workspace);
    const built = IntegrationProviders.make().find(provider);
    abortUnless(connectsWithOAuth(built), 404);
    if (!connectsWithOAuth(built)) return;
    if (!built.available()) {
        Inertia.flash('toast', { type: 'error', message: String(built.unavailableNote() ?? '') });

        return redirect(workspace.url('/integrations'));
    }

    const state = encryptString(
        phpJsonEncode({
            w: workspace.id,
            u: req.user<User>()!.id,
            p: provider,
            at: now().getTimestamp(),
            n: Str.random(16),
        }),
    );

    return Inertia.location(built.authorizeUrl(state));
};

/** PHP names the action redirect(); the router maps it by this name. */
export { redirectTo as redirect };

export const callback: Handler = async (req) => {
    const provider = String(req.routeParameter<string>('provider'));
    const built = IntegrationProviders.make().find(provider);
    abortUnless(connectsWithOAuth(built) && built.available(), 404);
    if (!connectsWithOAuth(built)) return;
    const workspace = await workspaceFromState(req, provider);
    if (workspace === null) {
        return redirect()
            .route('workspaces.index')
            .with('status', __('Connect :provider from a workspace’s Integrations page, so ServerOS knows which workspace it’s for.', { provider: built.name() }));
    }
    const back = workspace.url('/integrations');

    if (req.filled('error')) {
        Inertia.flash('toast', {
            type: 'error',
            message:
                req.queryParam('error') === 'access_denied'
                    ? __(':provider wasn’t connected: the app wasn’t allowed in.', { provider: built.name() })
                    : __(':provider didn’t finish connecting. Try again.', { provider: built.name() }),
        });

        return redirect().away(back);
    }

    let account;
    try {
        account = await built.exchange(req);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        Inertia.flash('toast', { type: 'error', message: e.message });

        return redirect().away(back);
    }
    const id = built.accountId(account);
    abortIf(id === '', 502);
    const fingerprint = Integration.fingerprintOf(provider, { account: id });
    const user = req.user<User>()!;

    let integration = await workspace.integrations().where('provider', provider).where('fingerprint', fingerprint).first();
    if (integration !== null) {
        await integration
            .forceFill({
                credentials: account.credentials,
                meta: { ...(integration.meta ?? {}), ...account.meta },
                status: Integration.CONNECTED,
                last_checked_at: now(),
                last_error: null,
            })
            .save();
        await Activity.record(workspace, 'integration.reconnect', integration.label, null, user, { provider: built.name() });
        Inertia.flash('toast', { type: 'success', message: __('Connected :name again.', { name: integration.label }) });
    } else {
        integration = await workspace.integrations().create({
            provider,
            label: await freeLabel(workspace, provider, account.label),
            credentials: account.credentials,
            fingerprint,
            meta: account.meta,
            status: Integration.CONNECTED,
            last_checked_at: now(),
            created_by: user.id,
        });
        await Activity.record(workspace, 'integration.connect', integration.label, null, user, { provider: built.name() });
        Inertia.flash('toast', { type: 'success', message: __('Connected :name.', { name: integration.label }) });
    }

    return redirect().away(workspace.url('/integrations/' + integration.id));
};

async function workspaceFromState(req: Request, provider: string): Promise<Workspace | null> {
    let state: unknown;
    try {
        state = JSON.parse(decryptString(String(req.queryParam('state') ?? '')));
    } catch (e) {
        if (e instanceof DecryptException || e instanceof SyntaxError) return null;
        throw e;
    }
    const user = req.user<User>();
    if (state === null || typeof state !== 'object') return null;
    const s = state as Record<string, unknown>;
    if (!isInt(s.w ?? null) || (s.p ?? null) !== provider || (s.u ?? null) !== (user?.id ?? null) || now().getTimestamp() - Math.trunc(Number(s.at ?? 0) || 0) > STATE_SECONDS) {
        return null;
    }
    const workspace = await Workspace.query().find(s.w as number);

    return workspace !== null && (await can(user, 'manageMachines', workspace)) ? workspace : null;
}

async function freeLabel(workspace: Workspace, provider: string, label: string): Promise<string> {
    label = mbSubstr(label.trim() === '' ? provider : label.trim(), 0, 76);
    const taken = (await workspace.integrations().where('provider', provider).pluck('label')) as unknown as string[];
    let candidate = label;
    for (let n = 2; taken.includes(candidate); n++) {
        candidate = `${label} ${n}`;
    }

    return candidate;
}
