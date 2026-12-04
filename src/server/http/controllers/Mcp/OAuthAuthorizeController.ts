/**
 * App\Http\Controllers\Mcp\OAuthAuthorizeController: the OAuth 2.1 consent page (PKCE S256,
 * public clients). The pending request lives in the session under a 40-character nonce.
 *
 *   show   GET  oauth/authorize   mcp.oauth.authorize
 *   store  POST oauth/authorize   mcp.oauth.approve     #[Audited]
 */
import crypto from 'node:crypto';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { McpOAuthClient } from '@/server/models/McpOAuthClient';
import { McpOAuthCode } from '@/server/models/McpOAuthCode';
import { McpToken } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { extensions } from '@/server/support/Extensions/Extensions';
import { parseUrl } from '@/server/support/Integrations/php';
import { OAuth } from '@/server/support/Mcp/OAuth';
import type { OAuthAudience } from '@/server/support/Mcp/OAuthAudience';
import { OAuthConsent } from '@/server/support/Mcp/OAuthConsent';
import { OAuthPage } from '@/server/support/Mcp/OAuthPage';
import { Inertia, inertia } from '../../inertia';
import { redirect } from '../../redirect';
import type { Request } from '../../Request';
import { HttpResponse } from '../../responses';
import type { Handler } from '../../types';

export const audit: ControllerAudit = { store: Audited };

const SESSION = 'mcp_oauth_requests';

type Pending = Record<string, Record<string, unknown>>;

/** rawurlencode() */
const rawurlencode = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/** Str::limit($s, $n, ''): the first n characters. */
const limit = (s: string, n: number): string => Str.limit(s, n, '');

function isLocal(redirectUri: string): boolean {
    return ['localhost', '127.0.0.1', '[::1]'].includes((parseUrl(redirectUri)?.host ?? '').toLowerCase());
}

function redirectTo(req: Request, uri: string, params: Record<string, string | null>): HttpResponse {
    const query = Object.entries({ ...params, iss: OAuth.issuer() })
        .filter(([, v]) => v !== null && v !== '')
        .map(([k, v]) => `${rawurlencode(k)}=${rawurlencode(String(v))}`)
        .join('&');
    const url = uri + (uri.includes('?') ? '&' : '?') + query;

    return req.header('X-Inertia') ? Inertia.location(url) : redirect().away(url);
}

function pending(req: Request): Pending {
    const value = req.session().get(SESSION, []);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Pending) : {};
}

function remember(req: Request, request: Record<string, unknown>): string {
    const nonce = Str.random(40);
    const at = now().getTimestamp();
    const kept = Object.entries(pending(req))
        .filter(([, r]) => Number(r.expires) > at)
        .slice(-9);
    kept.push([nonce, { ...request, expires: now().addMinutes(15).getTimestamp() }]);
    req.session().put(SESSION, Object.fromEntries(kept));

    return nonce;
}

function clientProps(client: McpOAuthClient, redirectUri: string): Record<string, unknown> {
    const parts = parseUrl(redirectUri) ?? {};

    return {
        name: client.name,
        known: OAuth.knownApp(redirectUri),
        redirectHost: parts.host || `${parts.scheme ?? ''}://`,
        redirectUri,
        local: isLocal(redirectUri),
        registeredAt: client.created_at?.toIso8601String() ?? null,
    };
}

async function audienceFor(resource: unknown): Promise<OAuthAudience | null> {
    for (const audience of Object.values(extensions().oauthAudiences())) {
        if (await audience.claims(resource)) return audience;
    }
    return null;
}

export const show: Handler = async (req) => {
    const problem = (message: string) => OAuthPage.problem(message, req);
    const client = await McpOAuthClient.query()
        .where('client_id', String(req.query.client_id ?? ''))
        .first();
    if (client === null) {
        return problem('This app isn’t registered with ServerOS, or its registration has expired. Remove ServerOS from the app, add it again, then connect.');
    }

    let redirectUri = req.query.redirect_uri ?? null;
    if (redirectUri === null && (client.redirect_uris ?? []).length === 1) redirectUri = client.redirect_uris[0];
    if (typeof redirectUri !== 'string' || !client.allowsRedirect(redirectUri)) {
        return problem('The app asked to send you back somewhere it didn’t register. For your safety, nothing was sent.');
    }
    const target = redirectUri;

    const rawState = req.query.state;
    const state = typeof rawState === 'string' ? limit(rawState, 1000) : null;
    // Anyone can register a client, so before consent only send errors back to apps we know or to this computer.
    const back = (error: string, description: string) =>
        OAuth.knownApp(target) !== null || isLocal(target)
            ? redirectTo(req, target, { error, error_description: description, state })
            : problem(`This app sent a sign-in request ServerOS can’t use. ${description} Try connecting again from the app.`);

    if (req.query.response_type !== 'code') return back('unsupported_response_type', 'Only response_type=code is supported.');
    const challenge = String(req.query.code_challenge ?? '');
    if (req.query.code_challenge_method !== 'S256' || !/^[A-Za-z0-9\-_]{43,128}$/.test(challenge)) {
        return back('invalid_request', 'PKCE with S256 is required.');
    }

    const user = req.user<User>()!;
    const resource = req.query.resource ?? null;
    const audience = await audienceFor(resource);
    if (audience === null) return back('invalid_target', 'That isn’t a ServerOS MCP server URL.');

    const consent = await audience.consent(req, user, resource);
    if (!(consent instanceof OAuthConsent)) return consent;
    const nonce = remember(req, {
        audience: audience.key(),
        client: client.id,
        redirect: target,
        redirect_sent: req.query.redirect_uri !== undefined && req.query.redirect_uri !== null,
        challenge,
        state,
        ...consent.pending,
    });

    return OAuthPage.frameless(
        await inertia('auth/OAuthAuthorize', {
            request: nonce,
            client: clientProps(client, target),
            ...consent.props,
        }).toResponse(req),
    );
};

export const store: Handler = async (req) => {
    const data = await req.validate({
        request: ['required', 'string', 'size:40'],
        decision: ['required', 'in:approve,deny'],
        workspace: ['nullable', 'integer'],
        write: ['boolean'],
        commands: ['boolean'],
        code: ['nullable', 'string', 'max:12'],
    });

    const all = pending(req);
    const key = String(data.request);
    const auth = all[key] ?? null;
    delete all[key];
    req.session().put(SESSION, all);

    AuditContext.nothingChanged();

    if (auth === null || Number(auth.expires) < now().getTimestamp()) {
        return OAuthPage.problem('That approval page expired. Start connecting again from the app.', req);
    }
    const client = await McpOAuthClient.query().whereKey(auth.client).firstOrFail();

    if (data.decision === 'deny') {
        return redirectTo(req, String(auth.redirect), { error: 'access_denied', error_description: 'The person said no.', state: (auth.state ?? null) as string | null });
    }

    const user = req.user<User>()!;
    const audience = extensions().oauthAudience(String(auth.audience ?? McpToken.WORKSPACE));
    if (audience === null) return OAuthPage.problem('That approval page expired. Start connecting again from the app.', req);
    const grant = await audience.approve(user, auth, data);
    if (grant instanceof HttpResponse) return grant;

    const code = Str.random(64);
    await McpOAuthCode.query().create({
        audience: audience.key(),
        code_hash: crypto.createHash('sha256').update(code).digest('hex'),
        mcp_oauth_client_id: client.id,
        user_id: user.id,
        workspace_id: grant.workspace?.id ?? null,
        redirect_uri: auth.redirect,
        redirect_uri_sent: Boolean(auth.redirect_sent ?? false),
        code_challenge: auth.challenge,
        scopes: grant.scopes,
        resource: grant.resource,
        expires_at: now().addMinutes(OAuth.CODE_MINUTES),
    });
    await audience.approved(user, client, grant);

    return redirectTo(req, String(auth.redirect), { code, state: (auth.state ?? null) as string | null });
};
