/** App\Http\Controllers\Mcp\OAuthRegistrationController: RFC 7591 dynamic client registration (public clients). */
import { Str } from '@/server/laravel/str';
import { McpOAuthClient } from '@/server/models/McpOAuthClient';
import { OAuth } from '@/server/support/Mcp/OAuth';
import { json, type JsonResponse } from '../../responses';
import type { Handler } from '../../types';

const GRANTS = ['authorization_code', 'refresh_token'];

function fail(error: string, description: string): JsonResponse {
    return json({ error, error_description: description }, 400);
}

/** The registration document: the JSON body, or the form when there is none. */
function document(raw: string, fallback: Record<string, unknown>): Record<string, unknown> {
    try {
        const decoded = JSON.parse(raw) as unknown;
        if (typeof decoded === 'object' && decoded !== null && Object.keys(decoded).length > 0) return decoded as Record<string, unknown>;
    } catch {
        // not JSON
    }
    return fallback;
}

export const __invoke: Handler = async (req) => {
    const data = document(req.getContent(), req.all());
    const uris = data.redirect_uris ?? null;

    if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10) {
        return fail('invalid_redirect_uri', 'Send redirect_uris: one to ten URLs.');
    }
    for (const uri of uris) {
        if (!OAuth.redirectAllowed(uri)) {
            return fail('invalid_redirect_uri', 'Redirect URIs must be HTTPS, HTTP to localhost, or an app’s own scheme, without a fragment.');
        }
    }
    const grants = data.grant_types ?? GRANTS;
    if (!Array.isArray(grants) || grants.some((g) => !GRANTS.includes(String(g)))) {
        return fail('invalid_client_metadata', 'Only authorization_code and refresh_token grants are supported.');
    }
    const responses = data.response_types ?? ['code'];
    if (!Array.isArray(responses) || responses.some((r) => String(r) !== 'code')) {
        return fail('invalid_client_metadata', 'Only the code response type is supported.');
    }

    const rawName = data.client_name;
    const name = (typeof rawName === 'string' ? rawName : rawName == null || rawName === false ? '' : String(rawName)).replace(/[\p{Cc}\p{Cf}]+/gu, '').trim();
    const clientUri = typeof data.client_uri === 'string' && data.client_uri.startsWith('https://') ? Str.limit(data.client_uri, 290, '') : null;

    const client = await McpOAuthClient.query().create({
        client_id: 'mcp_' + Str.random(32),
        name: name === '' ? 'An AI app' : Str.limit(name, 110, ''),
        redirect_uris: [...new Set(uris as string[])],
        client_uri: clientUri,
        software_id: typeof data.software_id === 'string' ? Str.limit(data.software_id, 110, '') : null,
        created_ip: req.ip(),
    });

    return json(
        {
            client_id: client.client_id,
            client_id_issued_at: client.created_at!.getTimestamp(),
            client_name: client.name,
            redirect_uris: client.redirect_uris,
            grant_types: GRANTS,
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
        },
        201,
    ).header('Cache-Control', 'no-store');
};
