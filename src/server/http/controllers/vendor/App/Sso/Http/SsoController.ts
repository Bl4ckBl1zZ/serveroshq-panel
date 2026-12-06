/**
 * App\Sso\Http\SsoController (app/Sso/Http/SsoController.php): signing in with SSO.
 *
 * start:             sso.start, `GET sso/{slug}`: picks the connection (by `connection`, by the
 *                    email's domain, or the only one; a chooser when there are several), keeps the
 *                    flow in the session and sends the browser to the identity provider. `?test=1`
 *                    is an admin's test sign-in, which only reports what came back.
 * callback:          sso.callback, OIDC's redirect URI.
 * metadata:          sso.saml.metadata, the SP metadata XML.
 * acs:               sso.saml.acs, takes the IdP's POST (no session there: SameSite cookies stay
 *                    behind on a cross-site POST), reads it, parks the outcome in the cache for five
 *                    minutes and 303s to samlFinish, where the session is back.
 * samlFinish:        sso.saml.finish.
 * sls:               sso.saml.sls, SAML single logout from the IdP.
 * backchannelLogout: sso.oidc.backchannel-logout, OIDC back-channel logout.
 * discover:          sso.discover, "Continue with SSO" from the sign-in page.
 */
import { Gate } from '@/server/auth/gate';
import { Inertia, inertia } from '@/server/http/inertia';
import { redirect } from '@/server/http/redirect';
import type { Request } from '@/server/http/Request';
import { abort, abortIf, json, response, type HttpResponse, type JsonResponse, type RedirectResponse } from '@/server/http/responses';
import { route } from '@/server/http/router';
import type { Handler, RouteParams } from '@/server/http/types';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { report } from '@/server/log';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import type { Builder } from '@/server/orm/Builder';
import { WorkspaceSsoConnection } from '@/server/sso/models/WorkspaceSsoConnection';
import type { TrackedSsoSession } from '@/server/sso/models/TrackedSsoSession';
import { OidcClient } from '@/server/sso/OidcClient';
import { SamlClient } from '@/server/sso/SamlClient';
import { SamlLogout } from '@/server/sso/SamlLogout';
import { SsoException } from '@/server/sso/SsoException';
import { SsoLinkRequired } from '@/server/sso/SsoLinkRequired';
import { SsoLogin } from '@/server/sso/SsoLogin';
import { SsoProfile } from '@/server/sso/SsoProfile';
import { SsoSession, type SsoFlow } from '@/server/sso/SsoSession';
import { SsoSessionTracker, type SsoSessionIds } from '@/server/sso/SsoSessionTracker';
import { SsoSignIn } from '@/server/sso/SsoSignIn';
import { WorkspaceSso } from '@/server/sso/WorkspaceSso';
import { begin as beginLink } from './SsoLinkController';

const RESULT_SECONDS = 300;
const TEST_SECONDS = 900;

type ProfileFields = { subject: string; email: string; name: string | null; groups: string[] };

function profileFields(profile: SsoProfile): ProfileFields {
    return { subject: profile.subject, email: profile.email, name: profile.name, groups: profile.groups };
}

function profileFrom(fields: ProfileFields): SsoProfile {
    return new SsoProfile(String(fields.subject), String(fields.email), fields.name ?? null, Array.isArray(fields.groups) ? fields.groups.map(String) : []);
}

function isInt(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value);
}

function loginUrl(): string {
    return WorkspaceSsoConnection.rootUrl(route('login', {}, false));
}

function away(req: Request, url: string): HttpResponse {
    return req.header('x-inertia') ? Inertia.location(url) : redirect().away(url);
}

function failed(message: string): RedirectResponse {
    return redirect().to(loginUrl()).with('oauth_error', message);
}

async function workspaceOf(connection: WorkspaceSsoConnection): Promise<Workspace> {
    return connection.related<Workspace>('workspace');
}

async function samlConnection(uid: unknown, withWorkspace = false): Promise<WorkspaceSsoConnection | null> {
    if (typeof uid !== 'string') return null;
    const query = WorkspaceSsoConnection.query().where('uid', uid).where('type', 'saml');
    return (withWorkspace ? query.with('workspace') : query).first();
}

export const start: Handler = async (req: Request, params: RouteParams) => {
    const workspace = await Workspace.query().where('slug', String(params.slug ?? '').toLowerCase()).first();
    const test = req.boolean('test');
    const email = SsoProfile.normalizeEmail(req.queryParam('email') ?? req.queryParam('login_hint'));
    const uid = req.queryParam<unknown>('connection');
    let connection: WorkspaceSsoConnection | null;

    if (test) {
        const user = req.user<User>();
        if (user === null) return redirect().guest(route('login'));
        if (workspace === null || !(await Gate.forUser(user).allows('manageSettings', workspace))) abort(403);
        const query = WorkspaceSsoConnection.forWorkspace(workspace);
        connection = typeof uid === 'string' ? await query.where('uid', uid).first() : await query.first();
        if (connection === null || !connection.isConfigured() || !workspace.hasSso()) {
            return testResult(req, workspace, { ok: false, error: 'Fill in the connection’s details first.', connection: connection?.uid ?? null });
        }
    } else {
        if (workspace === null || !workspace.hasSso()) {
            return failed('We couldn’t find SSO for that workspace. Check the link, or sign in another way.');
        }
        const usable = await WorkspaceSso.usableConnections(workspace);
        if (typeof uid === 'string') connection = usable.find((c) => c.uid === uid) ?? null;
        else if (email !== null) connection = (await WorkspaceSso.connectionForEmail(workspace, email)) ?? (usable.length === 1 ? usable[0] : null);
        else connection = usable.length === 1 ? usable[0] : null;

        if (connection === null && usable.length > 1 && typeof uid !== 'string') {
            const connections: { name: string; url: string }[] = [];
            for (const c of usable) connections.push({ name: c.name, url: await c.connectionStartUrl() });
            return inertia('auth/SsoChooser', { workspace: workspace.name, connections }).toResponse(req);
        }
        if (connection === null) {
            return failed('We couldn’t find SSO for that workspace. Check the link, or sign in another way.');
        }
    }

    const state = Str.random(48);
    const flow: SsoFlow = { connection: connection.id, test };
    let url: string;
    try {
        if (connection.isOidc()) {
            flow.nonce = Str.random(48);
            flow.verifier = Str.random(64);
            // A test always uses the connection's own address: passing it is what retires the shared one.
            flow.redirect_uri = test ? connection.ownRedirectUri() : connection.currentRedirectUri();
            flow.issuer = String(connection.issuer ?? '');
            flow.client_id = String(connection.client_id ?? '');
            url = await OidcClient.instance().authorizationUrl(connection, state, flow.nonce as string, flow.verifier as string, email, flow.redirect_uri as string);
        } else {
            const [loginAt, requestId] = await SamlClient.instance().loginUrl(connection, state);
            url = loginAt;
            flow.request_id = requestId;
        }
    } catch (e) {
        if (!(e instanceof SsoException)) throw e;
        return test ? testResult(req, workspace, { ok: false, error: e.message, detail: e.detail, connection: connection.uid }) : failed(e.message);
    }

    SsoSession.putFlow(req, state, flow);

    return away(req, url);
};

export const callback: Handler = async (req: Request, params: RouteParams) => {
    const uid = typeof params.connection === 'string' ? params.connection : null;
    const flow = SsoSession.pullFlow(req, String(req.queryParam('state', '') ?? ''));
    const id = flow?.connection ?? null;
    const connection = isInt(id) ? await WorkspaceSsoConnection.query().whereKey(id).first() : null;
    if (flow === null || connection === null || !connection.isOidc()) {
        return failed('That sign-in expired or was started in another browser. Start again.');
    }
    // The answer has to come back on the address this sign-in was sent out with, from the provider it was sent to.
    // Checked before the code goes anywhere: a code that landed on another connection's sign-in is never passed on.
    const arrivedAt = uid === null ? WorkspaceSsoConnection.redirectUri() : WorkspaceSsoConnection.rootUrl('/sso/callback/' + uid);
    if (
        (flow.redirect_uri ?? null) !== arrivedAt ||
        (uid === null ? !connection.shared_redirect_uri : uid !== connection.uid) ||
        (flow.issuer ?? null) !== String(connection.issuer ?? '') ||
        (flow.client_id ?? null) !== String(connection.client_id ?? '')
    ) {
        return failed('That sign-in came back to the wrong place. Start again.');
    }

    let claims: { id: Record<string, unknown>; userinfo: Record<string, unknown>; idToken: string };
    let profile: SsoProfile;
    try {
        const oidc = OidcClient.instance();
        await oidc.checkResponseIssuer(connection, req.queryParam<unknown>('iss'));
        const error = req.queryParam<unknown>('error');
        if (typeof error === 'string') {
            const description = req.queryParam<unknown>('error_description');
            throw new SsoException(
                error === 'access_denied' ? 'Your identity provider didn’t let you in. Ask your admin to give you access to ServerOS.' : 'Your identity provider couldn’t sign you in.',
                error + (typeof description === 'string' ? ': ' + description : ''),
            );
        }
        const code = req.queryParam<unknown>('code');
        if (typeof code !== 'string' || code === '') {
            throw new SsoException('Your identity provider didn’t finish signing you in. Try again?', 'No code in the callback.');
        }

        claims = (await oidc.claims(connection, code, String(flow.verifier), String(flow.nonce), arrivedAt)) as typeof claims;
        profile = oidc.toProfile(connection, claims.id, claims.userinfo);
        if (flow.test) {
            if (connection.shared_redirect_uri) {
                await connection.forceFill({ shared_redirect_uri: false }).save();
                await Activity.record(await connection.related<Workspace>('workspace'), 'sso.connection_update', connection.name, null, null, { changed: ['redirect_uri'] });
            }

            return await testPassed(req, connection, profile, Object.keys({ ...claims.userinfo, ...claims.id }));
        }
    } catch (e) {
        if (!(e instanceof SsoException)) throw e;
        return fail(req, connection, flow, e);
    }

    return finish(req, connection, profile, {
        oidc_sid: typeof claims.id.sid === 'string' ? claims.id.sid : null,
        oidc_sub: profile.subject,
        id_token: claims.idToken,
    });
};

export const metadata: Handler = async (_req: Request, params: RouteParams) => {
    const model = await samlConnection(params.connection);
    abortIf(model === null, 404);

    return response(await SamlClient.instance().metadata(model!), 200, { 'Content-Type': 'application/samlmetadata+xml' });
};

export const acs: Handler = async (req: Request, params: RouteParams) => {
    const model = await samlConnection(params.connection);
    const raw = req.input('SAMLResponse');
    if (model === null || typeof raw !== 'string' || raw === '') {
        return response('This address takes SAML responses from an identity provider.', 400, { 'Content-Type': 'text/plain' });
    }

    let outcome: Record<string, unknown>;
    try {
        const result = await SamlClient.instance().consume(model, raw);
        outcome = {
            profile: profileFields(result.profile),
            inResponseTo: result.inResponseTo,
            attributes: Object.keys(result.attributes),
            ids: {
                saml_name_id: result.nameId,
                saml_name_id_format: result.nameIdFormat,
                saml_session_index: result.sessionIndex,
            },
            encrypted: result.encrypted,
        };
    } catch (e) {
        if (e instanceof SsoException) {
            outcome = { error: e.message, detail: e.detail };
        } else {
            report(e);
            outcome = { error: 'The sign-in from your identity provider couldn’t be read.', detail: null };
        }
    }

    const key = Str.random(48);
    const relay = req.input('RelayState');
    await Cache.put('sso:saml:result:' + key, { ...outcome, connection: model.id, relay: typeof relay === 'string' ? relay : null }, RESULT_SECONDS);

    return redirect().to(WorkspaceSsoConnection.rootUrl(route('sso.saml.finish', { connection: model.uid, key }, false)), 303);
};

export const samlFinish: Handler = async (req: Request, params: RouteParams) => {
    const model = await samlConnection(params.connection);
    const outcome = await Cache.pull<Record<string, unknown> | null>('sso:saml:result:' + String(req.queryParam('key', '') ?? ''));
    if (model === null || outcome === null || typeof outcome !== 'object' || Array.isArray(outcome) || (outcome.connection ?? null) !== model.id) {
        return failed('That sign-in expired. Start again.');
    }

    if (outcome.error !== undefined && outcome.error !== null) {
        let flow = typeof outcome.relay === 'string' ? SsoSession.pullFlow(req, outcome.relay) : null;
        if ((flow?.connection ?? null) !== model.id) {
            flow = null;
        }

        return fail(req, model, flow, new SsoException(String(outcome.error), typeof outcome.detail === 'string' ? outcome.detail : null));
    }

    const profile = profileFrom(outcome.profile as ProfileFields);
    const inResponseTo = outcome.inResponseTo ?? null;
    let flow: SsoFlow | null;
    if (typeof inResponseTo === 'string') {
        flow = SsoSession.pullSamlFlow(req, model.id, inResponseTo);
        if (flow === null) {
            return failed('That sign-in was started in another browser, or has already been used. Start again.');
        }
    } else {
        if (!model.allow_idp_initiated) {
            return failed(`${(await workspaceOf(model)).name} only takes sign-ins started from ServerOS. Sign in from here with SSO.`);
        }
        flow = { connection: model.id, test: false };
    }

    if (flow.test) {
        const attributes = Array.isArray(outcome.attributes) ? outcome.attributes : [];
        const received = attributes.filter((name): name is string => typeof name === 'string');
        return testPassed(req, model, profile, received, { encrypted: Boolean(outcome.encrypted ?? false) });
    }

    const ids = outcome.ids !== null && typeof outcome.ids === 'object' && !Array.isArray(outcome.ids) ? (outcome.ids as SsoSessionIds) : {};
    return finish(req, model, profile, ids);
};

export const sls: Handler = async (req: Request, params: RouteParams) => {
    const model = await samlConnection(params.connection, true);
    if (model === null) {
        return response('This address takes SAML logout messages from an identity provider.', 404, { 'Content-Type': 'text/plain' });
    }

    const samlLogout = SamlLogout.instance();
    let message: Awaited<ReturnType<SamlLogout['receive']>>;
    try {
        message = await samlLogout.receive(model, req);
    } catch (e) {
        if (e instanceof SsoException) return response(e.message, 400, { 'Content-Type': 'text/plain' });
        report(e);
        return response('The logout message couldn’t be read.', 400, { 'Content-Type': 'text/plain' });
    }

    if (message.kind === 'response') {
        return redirect().to(loginUrl());
    }

    await SsoSessionTracker.instance().endAtIdp(
        model,
        (query: Builder<TrackedSsoSession>) => {
            query.where('saml_name_id', message.nameId);
            if (message.sessionIndexes.length > 0) query.whereIn('saml_session_index', message.sessionIndexes);
        },
        'saml',
    );

    // The sessions end whatever state the connection is in. Only a connection in use sends the browser back to its provider.
    const answer = model.enabled && (await model.related<Workspace>('workspace')).hasSso() ? await samlLogout.answer(model, message.id, message.relayState, message.binding) : null;
    if (answer !== null && 'redirect' in answer) return redirect().away(answer.redirect);
    if (answer !== null && 'html' in answer) {
        return response(answer.html, 200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store, private',
            'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${answer.nonce}'; form-action ${answer.origin}; base-uri 'none'; frame-ancestors 'none'`,
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Referrer-Policy': 'no-referrer',
        });
    }
    return redirect().to(loginUrl());
};

/** PHP base64_decode($s, true) of a JWT segment (after strtr '-_' to '+/'): null when it isn't base64. */
function decodeSegment(segment: string): string | null {
    const b64 = segment.replace(/-/g, '+').replace(/_/g, '/');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return null;
    return Buffer.from(b64, 'base64').toString('utf8');
}

/** The spec asks for 200 when it checked out (matched or not), 400 when it didn't. */
export const backchannelLogout: Handler = async (req: Request): Promise<JsonResponse> => {
    const token = req.input('logout_token');
    const headers = { 'Cache-Control': 'no-store, private' };
    if (typeof token !== 'string' || token.split('.').length - 1 !== 2) {
        return json({ error: 'invalid_request', error_description: 'Send a logout_token.' }, 400, headers);
    }

    let claims: unknown = null;
    const decoded = decodeSegment(token.split('.')[1]);
    try {
        claims = decoded === null ? null : JSON.parse(decoded);
    } catch {
        claims = null;
    }
    const isObject = claims !== null && typeof claims === 'object' && !Array.isArray(claims);
    const fields = (isObject ? claims : {}) as Record<string, unknown>;
    const issuer = isObject && typeof fields.iss === 'string' ? fields.iss : null;
    const audiences: unknown[] = isObject ? (Array.isArray(fields.aud) ? fields.aud : [fields.aud ?? null]) : [];
    const clientIds = audiences.filter((aud): aud is string => typeof aud === 'string');

    const candidates: WorkspaceSsoConnection[] = [];
    if (issuer !== null) {
        const found = (await WorkspaceSsoConnection.query()
            .where('type', 'oidc')
            .where('enabled', true)
            .where('issuer', issuer)
            .whereIn('client_id', clientIds)
            .with('workspace')
            .orderBy('id')
            .get()) as WorkspaceSsoConnection[];
        for (const connection of found) if ((await workspaceOf(connection)).hasSso()) candidates.push(connection);
    }

    let error = 'The logout token is for no connection here.';
    let passed = 0;
    const oidc = OidcClient.instance();
    const tracker = SsoSessionTracker.instance();
    for (const connection of candidates) {
        let subject: { sid: string | null; sub: string | null };
        try {
            subject = await oidc.verifyLogoutToken(connection, token);
        } catch (e) {
            if (!(e instanceof SsoException)) throw e;
            error = e.message;
            continue;
        }
        passed++;
        await tracker.endAtIdp(
            connection,
            (query: Builder<TrackedSsoSession>) => {
                if (subject.sid !== null) query.where('oidc_sid', subject.sid);
                if (subject.sub !== null) query.where('oidc_sub', subject.sub);
            },
            'oidc',
        );
    }

    return passed > 0 ? json([], 200, headers) : json({ error: 'invalid_request', error_description: error }, 400, headers);
};

export const discover: Handler = async (req: Request) => {
    const email = SsoProfile.normalizeEmail(req.input('email'));
    if (email === null) {
        return redirect().back().withErrors({ sso_email: 'Enter your work email address.' });
    }
    const domain = email.slice(email.lastIndexOf('@') + 1);

    const connection = await WorkspaceSsoConnection.query()
        .where('enabled', true)
        .whereHas('domains', (query) => query.where('domain', domain).whereNotNull('verified_at'))
        .with('workspace')
        .first();

    if (connection === null || !(await workspaceOf(connection)).hasSso() || !connection.isConfigured()) {
        return redirect().back().withErrors({ sso_email: 'We couldn’t find SSO for that email. Sign in another way, or ask your admin.' });
    }

    const url = (await connection.connectionStartUrl()) + '&' + new URLSearchParams({ email }).toString();

    return away(req, url);
};

async function finish(req: Request, connection: WorkspaceSsoConnection, profile: SsoProfile, ids: SsoSessionIds): Promise<HttpResponse> {
    let user: User;
    try {
        user = await SsoSignIn.instance().signIn(connection, profile);
    } catch (e) {
        if (e instanceof SsoLinkRequired) {
            beginLink(req, connection, profile, e.user, ids);
            return redirect().to(WorkspaceSsoConnection.rootUrl(route('sso.link', {}, false)));
        }
        if (e instanceof SsoException) return failed(e.message);
        throw e;
    }

    return SsoLogin.instance().complete(req, connection, user, ids);
}

async function fail(req: Request, connection: WorkspaceSsoConnection, flow: SsoFlow | null, e: SsoException): Promise<HttpResponse> {
    if (flow?.test && req.user() !== null) {
        const workspace = await workspaceOf(connection);
        await Activity.record(workspace, 'sso.connection_test', connection.name, null, null, { ok: false });

        return testResult(req, workspace, { ok: false, error: e.message, detail: e.detail, connection: connection.uid });
    }

    return failed(e.message);
}

async function testPassed(req: Request, connection: WorkspaceSsoConnection, profile: SsoProfile, received: string[], extra: Record<string, unknown> = {}): Promise<HttpResponse> {
    const preview = await SsoSignIn.instance().preview(connection, profile);
    await connection.forceFill({ tested_at: now() }).save();
    const workspace = await workspaceOf(connection);
    await Activity.record(workspace, 'sso.connection_test', connection.name, null, null, { ok: true });

    return testResult(req, workspace, {
        ok: true,
        connection: connection.uid,
        subject: profile.subject,
        email: profile.email,
        name: profile.name,
        groups: profile.groups,
        received: received.slice(0, 60),
        ...preview,
        ...extra,
    });
}

async function testResult(req: Request, workspace: Workspace, result: Record<string, unknown>): Promise<RedirectResponse> {
    const key = Str.random(32);
    await Cache.put('sso:test:' + key, { ...result, user: req.user<User>()?.id ?? null, workspace: workspace.id, at: now().toIso8601String() }, TEST_SECONDS);

    return redirect().away(workspace.url().replace(/\/+$/, '') + '/settings/security?sso_test=' + key + '#single-sign-on');
}

/** SsoController::testOutcome(): what a test sign-in this person started found, for the Security page. */
export async function testOutcome(req: Request, workspace: Workspace): Promise<Record<string, unknown> | null> {
    const key = req.queryParam<unknown>('sso_test');
    const result = typeof key === 'string' && key !== '' ? await Cache.get<Record<string, unknown> | null>('sso:test:' + key) : null;

    if (result === null || typeof result !== 'object' || Array.isArray(result) || (result.user ?? null) !== (req.user<User>()?.id ?? null) || (result.workspace ?? null) !== workspace.id) {
        return null;
    }
    const { user: _user, workspace: _workspace, ...rest } = result;

    return rest;
}
