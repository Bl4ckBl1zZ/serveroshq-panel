/**
 * App\Http\Controllers\GitHubAppSetupController (app/Http/Controllers/GitHubAppSetupController.php):
 * a self-hosted install needs a GitHub App of its own before workspaces can deploy private
 * repositories. This makes one from a manifest (GitHub fills everything in) or saves one made
 * by hand. canManage() is also read by the shared props (githubAppSetup).
 */
import { createPrivateKey } from 'node:crypto';
import { transaction } from '@/server/db';
import { ConnectionException, Http } from '@/server/httpClient';
import { rawurlencode } from '@/server/httpClient/php';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { DecryptException, decryptString, encryptString } from '@/server/laravel/encrypter';
import { filterIp } from '@/server/laravel/ip';
import { Str } from '@/server/laravel/str';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { Activity } from '@/server/models/Activity';
import { GitHubAppSetting } from '@/server/models/GitHubAppSetting';
import { GitHubInstallation } from '@/server/models/GitHubInstallation';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Edition } from '@/server/support/Edition';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { StoredGitHubApp } from '@/server/support/GitHub/StoredGitHubApp';
import { filled, hashEquals, isInt, parseUrl } from '@/server/support/Integrations/php';
import { Inertia, inertia, phpJsonEncode } from '../inertia';
import { redirect, toRoute } from '../redirect';
import type { Request } from '../Request';
import { abortIf, abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    store: Audited,
    destroy: Audited,
};

const STATE_KEY = 'github_app_manifest_state';

const STATE_TTL_SECONDS = 3600;

const FROM_ENVIRONMENT = 'This install’s GitHub App is set in .env.';

/** Only the install's admin may give a self-hosted panel its GitHub App. */
export async function canManage(user: User | null, workspace: Workspace): Promise<boolean> {
    return Edition.installAdmin(user, workspace);
}

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>();
    abortUnless(await canManage(user, workspace), 404);

    const state = encryptString(phpJsonEncode({ workspace: workspace.id, user: user!.id, at: now().getTimestamp() }));
    req.session().put(STATE_KEY, state);
    const stored = await GitHubApp.stored();
    const host = parseUrl(base())?.host ?? '';

    return inertia('workspace/settings/GitHubApp', {
        workspace: await workspace.toPageProps(),
        app: GitHubApp.fromEnvironment()
            ? { source: 'environment', name: await GitHubApp.setting('slug'), owner: null, url: null, id: await GitHubApp.setting('id') }
            : stored === null
              ? null
              : {
                    source: 'settings',
                    name: stored.name ?? stored.slug,
                    owner: stored.owner_login,
                    url: stored.html_url ?? `https://github.com/apps/${rawurlencode(stored.slug)}`,
                    id: stored.app_id,
                },
        connected: await workspace.githubInstallations().count(),
        urls: urls(),
        manifest: manifest(),
        webhooks: reachable(),
        state,
        defaultName: Str.limit(`ServerOS ${host}`, 34, ''),
        webhookSecret: Str.random(40),
    });
};

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;
    abortUnless(await canManage(user, workspace), 404);
    abortIf(GitHubApp.fromEnvironment(), 409, FROM_ENVIRONMENT);

    const data = await req.validate(
        {
            app_id: ['required', 'string', 'regex:/^\\d{1,12}$/'],
            client_id: ['required', 'string', 'max:64', 'regex:/^[A-Za-z0-9._-]+$/'],
            client_secret: ['required', 'string', 'max:128'],
            private_key: ['required', 'string', 'max:10000'],
            webhook_secret: ['nullable', 'string', 'max:128'],
        },
        { 'app_id.regex': 'The App ID is a number, at the top of the app’s page on GitHub.' },
    );

    const key = GitHubApp.readKey(String(data.private_key));
    if (!isPrivateKey(key)) {
        throw ValidationException.withMessages({ private_key: 'That isn’t a private key. Paste the whole .pem file GitHub gave you, from -----BEGIN to -----END.' });
    }
    const appId = String(data.app_id);
    const described = await GitHubApp.make().describe(appId, key);
    if (described === null) {
        throw ValidationException.withMessages({
            private_key: `GitHub didn’t accept this private key for app ${appId}. Check the App ID, and that the key is one of this app’s.`,
        });
    }
    if (!(await clientCredentialsWork(String(data.client_id), String(data.client_secret)))) {
        throw ValidationException.withMessages({ client_secret: 'GitHub didn’t accept that client ID and secret together.' });
    }

    await save(user, workspace, {
        app_id: appId,
        slug: described.slug,
        name: described.name,
        owner_login: described.owner,
        html_url: described.html_url,
        client_id: String(data.client_id),
        client_secret: String(data.client_secret),
        private_key: key,
        webhook_secret: filled(data.webhook_secret ?? null) ? String(data.webhook_secret) : null,
    });
    Inertia.flash('toast', { type: 'success', message: `Saved ${described.slug}. Now connect your GitHub account.` });

    return toRoute('workspace.github.app', { workspace: workspace.slug });
};

export const created: Handler = async (req) => {
    const state = String(req.queryParam('state') ?? '');
    const expected = req.session().pull<unknown>(STATE_KEY);
    const workspace = typeof expected === 'string' && state !== '' && hashEquals(expected, state) ? await workspaceFromState(req, state) : null;
    if (workspace === null) {
        return redirect()
            .route('workspaces.index')
            .with('status', 'That GitHub App setup link has expired. Open Settings › General › Set up GitHub and try again.');
    }
    const backTo = `${workspace.url()}/settings/github/app`;
    abortIf(GitHubApp.fromEnvironment(), 409, FROM_ENVIRONMENT);

    const made = await GitHubApp.make().convertManifest(String(req.queryParam('code') ?? ''));
    if (made === null) {
        Inertia.flash('toast', {
            type: 'error',
            message:
                'GitHub made the app but wouldn’t hand over its keys here. The link only works once, within an hour. Delete the app on GitHub and try again, or set it up by hand.',
        });

        return redirect().away(backTo);
    }

    await save(req.user<User>()!, workspace, {
        app_id: made.id,
        slug: made.slug,
        name: made.name,
        owner_login: made.owner,
        html_url: made.html_url,
        client_id: made.client_id,
        client_secret: made.client_secret,
        private_key: made.pem,
        webhook_secret: made.webhook_secret,
    });
    Inertia.flash('toast', { type: 'success', message: `Made ${made.slug} on GitHub. Now connect your GitHub account.` });

    return redirect().away(backTo);
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    abortUnless(await canManage(req.user<User>(), workspace), 404);
    abortIf(GitHubApp.fromEnvironment(), 409, FROM_ENVIRONMENT);

    const stored = await GitHubApp.stored();
    if (stored !== null) {
        await transaction(async () => {
            await GitHubInstallation.query().delete();
            await GitHubAppSetting.query().delete();
        });
        StoredGitHubApp.forget();
        await Cache.forget(`github:bot-id:${stored.slug}`);
        await Activity.record(workspace, 'github.app_removed', stored.slug);
    }
    Inertia.flash('toast', { type: 'success', message: 'Removed the GitHub App from ServerOS. To delete it on GitHub too, open the app’s settings there.' });

    return toRoute('workspace.github.app', { workspace: workspace.slug });
};

async function save(user: User, workspace: Workspace, values: Record<string, string | null>): Promise<void> {
    await transaction(async () => {
        const previous = await GitHubAppSetting.query().latest('id').first();
        if (previous !== null && previous.app_id !== values.app_id) {
            // Installations belong to the app they were made for.
            await GitHubInstallation.query().delete();
        }
        await GitHubAppSetting.query().delete();
        await GitHubAppSetting.query().create({ ...values, created_by: user.id });
    });
    StoredGitHubApp.forget();
    await Activity.record(workspace, 'github.app_set_up', values.slug);
}

/** openssl_pkey_get_private($key) !== false. */
function isPrivateKey(key: string): boolean {
    try {
        createPrivateKey(key);
        return true;
    } catch {
        return false;
    }
}

async function clientCredentialsWork(clientId: string, secret: string): Promise<boolean> {
    let error: unknown;
    try {
        error = (
            await Http.timeout(10).acceptJson().post('https://github.com/login/oauth/access_token', {
                client_id: clientId,
                client_secret: secret,
                code: 'serveros-credentials-check',
            })
        ).json('error');
    } catch (e) {
        if (e instanceof ConnectionException) return true;
        throw e;
    }

    return !['incorrect_client_credentials', 'unauthorized_client'].includes(error as string);
}

async function workspaceFromState(req: Request, state: string): Promise<Workspace | null> {
    let data: unknown;
    try {
        data = JSON.parse(decryptString(state));
    } catch (e) {
        if (e instanceof DecryptException || e instanceof SyntaxError) return null;
        throw e;
    }
    const user = req.user<User>();
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
    const d = data as Record<string, unknown>;
    if (!isInt(d.workspace ?? null) || (d.user ?? null) !== (user?.id ?? null) || now().getTimestamp() - (Math.trunc(Number(d.at ?? 0)) || 0) > STATE_TTL_SECONDS) {
        return null;
    }

    const workspace = await Workspace.query().find(d.workspace as number);

    return workspace !== null && (await canManage(user, workspace)) ? workspace : null;
}

function base(): string {
    return String(config('app.url') ?? '').replace(/\/+$/, '');
}

function urls(): { homepage: string; callback: string; webhook: string; created: string } {
    return {
        homepage: base(),
        callback: `${base()}/github/setup`,
        webhook: `${base()}/api/github/webhook`,
        created: `${base()}/github/app/created`,
    };
}

/** What GitHub needs to make the app: the page adds its name and whether other accounts may install it. */
function manifest(): Record<string, unknown> {
    const u = urls();
    const made: Record<string, unknown> = {
        url: u.homepage,
        redirect_url: u.created,
        callback_urls: [u.callback],
        request_oauth_on_install: true,
        setup_on_update: true,
        // "members" lets the connect flow check an organization's owner
        // (GET /user/memberships/orgs/{org}); without it that call is refused.
        default_permissions: { contents: 'write', pull_requests: 'write', metadata: 'read', members: 'read' },
    };

    // GitHub turns down webhook URLs it can't reach, so a panel only on a private network gets
    // an app without one (no deploy on push).
    return reachable() ? { ...made, hook_attributes: { url: u.webhook, active: true }, default_events: ['push', 'pull_request'] } : made;
}

function reachable(): boolean {
    const host = (parseUrl(base())?.host ?? '').toLowerCase();
    if (host === '' || host === 'localhost' || !host.includes('.')) return false;
    for (const suffix of ['.localhost', '.local', '.test', '.internal', '.lan', '.home.arpa', '.example']) {
        if (host.endsWith(suffix)) return false;
    }
    const ip = host.replace(/^[[\]]+|[[\]]+$/g, '');
    if (filterIp(ip)) return filterIp(ip, { noPriv: true, noRes: true });

    return true;
}
