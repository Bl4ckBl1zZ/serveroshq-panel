/**
 * App\Http\Controllers\Mcp\OAuthTokenController: the token endpoint (authorization_code with
 * PKCE S256, refresh_token) and RFC 7009 revocation. Access tokens `soa_` + 48 (60 minutes),
 * refresh tokens `sor_` + 48 (30 days); only their SHA-256 hashes are stored.
 */
import crypto from 'node:crypto';
import { transaction } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { McpOAuthClient } from '@/server/models/McpOAuthClient';
import { McpOAuthCode } from '@/server/models/McpOAuthCode';
import { McpToken } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { Builder } from '@/server/orm/Builder';
import { extensions } from '@/server/support/Extensions/Extensions';
import type { Request } from '../../Request';
import { json, type JsonResponse } from '../../responses';
import type { Handler } from '../../types';

const sha256 = (value: string): string => crypto.createHash('sha256').update(value).digest('hex');

function hashEquals(known: string, user: string): boolean {
    const a = Buffer.from(known);
    const b = Buffer.from(user);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** $request->input($key, $default) as a string, PHP's (string) cast. */
function input(req: Request, key: string, fallback = ''): string {
    const value = req.input<unknown>(key);
    if (value === undefined) return fallback;
    if (value === null || value === false) return '';
    if (value === true) return '1';
    return typeof value === 'object' ? 'Array' : String(value);
}

function fail(error: string, description: string, status = 400): JsonResponse {
    return json({ error, error_description: description }, status).header('Cache-Control', 'no-store');
}

function scopes(audience: string | null, requested: string | string[] | null): string[] | null {
    return extensions().oauthAudience(audience ?? McpToken.WORKSPACE)?.normalise(requested) ?? null;
}

/** OAuthTokenController::challenge(): base64url(sha256(verifier)), unpadded. */
export function challenge(verifier: string): string {
    return crypto.createHash('sha256').update(verifier).digest('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function tokens(token: McpToken, access: string, refresh: string): JsonResponse {
    return json({
        access_token: access,
        token_type: 'Bearer',
        expires_in: McpToken.ACCESS_MINUTES * 60,
        refresh_token: refresh,
        scope: (token.scopes ?? []).join(' '),
    })
        .header('Cache-Control', 'no-store')
        .header('Pragma', 'no-cache');
}

async function exchange(req: Request): Promise<JsonResponse> {
    const client = await McpOAuthClient.query().where('client_id', input(req, 'client_id')).first();
    if (client === null) return fail('invalid_client', 'Unknown client_id.', 401);
    const verifier = input(req, 'code_verifier', '');
    if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return fail('invalid_request', 'Send the PKCE code_verifier.');

    const access = McpToken.secret('access');
    const refresh = McpToken.secret('refresh');
    const token = await transaction(async (): Promise<McpToken | null> => {
        const code = await McpOAuthCode.query().lockForUpdate().where('code_hash', sha256(input(req, 'code', ''))).first();
        if (code === null || code.mcp_oauth_client_id !== client.id || !hashEquals(code.code_challenge, challenge(verifier))) return null;
        if (code.used_at != null) {
            if (code.mcp_token_id != null) {
                for (const used of await McpToken.query().scope('active').whereKey(code.mcp_token_id).get()) await used.revoke();
            }
            return null;
        }

        const valid =
            code.expires_at.isFuture() &&
            hashEquals(code.redirect_uri, input(req, 'redirect_uri', code.redirect_uri_sent ? '' : code.redirect_uri)) &&
            (!req.filled('resource') || input(req, 'resource').replace(/\/+$/, '') === code.resource.replace(/\/+$/, ''));
        if (!valid) return null;
        await code.forceFill({ used_at: now() }).save();

        const granted = scopes(code.audience, code.scopes);
        if (granted === null) return null;
        const created = await McpToken.query().create({
            audience: code.audience,
            workspace_id: code.workspace_id,
            user_id: code.user_id,
            mcp_oauth_client_id: client.id,
            kind: 'oauth',
            name: client.name,
            scopes: granted,
            token_hash: McpToken.hash(access),
            token_prefix: access.slice(0, 12),
            refresh_hash: McpToken.hash(refresh),
            expires_at: now().addMinutes(McpToken.ACCESS_MINUTES),
            refresh_expires_at: now().addDays(McpToken.REFRESH_DAYS),
        });
        await code.forceFill({ mcp_token_id: created.id }).save();

        return created;
    });

    if (token === null) return fail('invalid_grant', 'The code is invalid, expired, already used, or doesn’t match this client, redirect or verifier.');

    return tokens(token, access, refresh);
}

async function refreshGrant(req: Request): Promise<JsonResponse> {
    const client = await McpOAuthClient.query().where('client_id', input(req, 'client_id')).first();
    if (client === null) return fail('invalid_client', 'Unknown client_id.', 401);

    const access = McpToken.secret('access');
    const refresh = McpToken.secret('refresh');
    const token = await transaction(async (): Promise<McpToken | null> => {
        const found = await McpToken.query()
            .scope('active')
            .lockForUpdate()
            .where('refresh_hash', McpToken.hash(input(req, 'refresh_token', '')))
            .where('mcp_oauth_client_id', client.id)
            .first();
        if (found === null || found.refresh_expires_at == null || found.refresh_expires_at.isPast()) return null;
        if (found.audience === McpToken.WORKSPACE && found.workspace_id !== null) {
            const workspace = await found.related<Workspace>('workspace');
            const user = await found.related<User>('user');
            if (workspace && user && (await workspace.roleOf(user)) === null) {
                await found.revoke();
                return null;
            }
        }
        if (found.workspace_id !== null) {
            const workspace = await found.related<Workspace>('workspace');
            const user = await found.related<User>('user');
            if (workspace && user && (await workspace.signInRefusal(user)) !== null) return null;
        }
        const asked = scopes(found.audience, input(req, 'scope'));
        if (asked === null) return null;
        if (req.filled('scope')) found.scopes = (found.scopes ?? []).filter((s) => asked.includes(s));
        await found
            .forceFill({
                token_hash: McpToken.hash(access),
                token_prefix: access.slice(0, 12),
                refresh_hash: McpToken.hash(refresh),
                expires_at: now().addMinutes(McpToken.ACCESS_MINUTES),
                refresh_expires_at: now().addDays(McpToken.REFRESH_DAYS),
            })
            .save();

        return found;
    });

    return token === null ? fail('invalid_grant', 'The refresh token is invalid, expired or revoked. Connect again.') : tokens(token, access, refresh);
}

export const token: Handler = async (req) => {
    const grant = req.input<unknown>('grant_type');
    if (grant === 'authorization_code') return exchange(req);
    if (grant === 'refresh_token') return refreshGrant(req);
    return fail('unsupported_grant_type', 'Use authorization_code or refresh_token.');
};

/** RFC 7009: always 200, so it can't reveal which tokens exist. */
export const revoke: Handler = async (req) => {
    const secret = input(req, 'token', '');
    const client = await McpOAuthClient.query().where('client_id', input(req, 'client_id', '')).first();
    if (secret !== '' && client !== null) {
        const hash = McpToken.hash(secret);
        const found = await McpToken.query()
            .scope('active')
            .where('mcp_oauth_client_id', client.id)
            .where((q: Builder<McpToken>) => q.where('token_hash', hash).orWhere('refresh_hash', hash))
            .get();
        for (const t of found) {
            await t.revoke();
            if (t.workspace_id !== null) {
                const person = (await t.related<User | null>('user'))?.name ?? null;
                const meta = Object.fromEntries(Object.entries({ kind: 'oauth', by_client: true, person }).filter(([, v]) => v !== null && v !== '' && v !== false));
                await Activity.system(t.workspace_id, 'mcp.revoke', await t.label(), null, meta);
            }
        }
    }

    return json({}).header('Cache-Control', 'no-store');
};
