/**
 * App\Support\Mcp\OAuth (app/Support/Mcp/OAuth.php): the OAuth 2.1 authorization server's
 * addresses and rules (issuer, a workspace's MCP resource, allowed redirect URIs, metadata).
 */
import { config } from '@/server/laravel/config';
import { route } from '@/server/http/router';
import { Scopes } from '@/server/mcp/Scopes';
import { Workspace } from '@/server/models/Workspace';
import { extensions } from '@/server/support/Extensions/Extensions';
import { parseUrl } from '@/server/support/Integrations/php';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';

const rtrimSlash = (s: string): string => s.replace(/\/+$/, '');

export const OAuth = {
    CODE_MINUTES: 10,

    issuer(): string {
        return rtrimSlash(String(config('app.url') ?? ''));
    },

    resource(workspace: Workspace, legacy = false): string {
        return route(legacy ? 'mcp.legacy' : 'mcp', { workspace: workspace.slug });
    },

    async workspaceFor(resource: unknown): Promise<Workspace | null> {
        if (typeof resource !== 'string' || resource === '') return null;
        const parts = parseUrl(resource);
        const host = (parts?.host ?? '').toLowerCase();
        const slug = host === Dashboard.host() ? (parts?.path ?? '').replace(/^\/+/, '').split('/', 2)[0] : Dashboard.slugFromLegacyHost(host);
        if (slug === null || slug === '') return null;

        const workspace = await Workspace.query().where('slug', slug).first();
        if (workspace === null) return null;
        const named = [OAuth.resource(workspace), OAuth.resource(workspace, true)].some((url) => rtrimSlash(resource) === rtrimSlash(url));

        return named ? workspace : null;
    },

    async resourceFor(workspace: Workspace, requested: unknown): Promise<string> {
        if (typeof requested === 'string' && (await OAuth.workspaceFor(requested))?.is(workspace)) return requested;
        return OAuth.resource(workspace);
    },

    redirectAllowed(uri: unknown): boolean {
        if (typeof uri !== 'string' || uri === '' || Buffer.byteLength(uri, 'utf8') > 2000 || /[\s<>"\\]/.test(uri)) return false;
        const parts = parseUrl(uri);
        if (parts === null || parts.scheme === undefined || parts.fragment !== undefined) return false;
        const scheme = parts.scheme.toLowerCase();
        const host = (parts.host ?? '').toLowerCase();

        if (scheme === 'https') return host !== '' && parts.user === undefined && parts.pass === undefined;
        if (scheme === 'http') return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host);
        if (
            ['javascript', 'data', 'file', 'vbscript', 'about', 'blob', 'ftp', 'ws', 'wss', 'mailto', 'tel', 'sms', 'intent', 'chrome', 'view-source'].includes(scheme)
        ) {
            return false;
        }
        return /^[a-z][a-z0-9.+-]{1,60}$/.test(scheme);
    },

    knownApp(redirectUri: string): string | null {
        const parts = parseUrl(redirectUri) ?? {};
        const scheme = (parts.scheme ?? '').toLowerCase();
        const host = (parts.host ?? '').toLowerCase();

        if (scheme === 'https' && ['claude.ai', 'claude.com'].includes(host)) return 'claude';
        if (scheme === 'https' && ['chatgpt.com', 'chat.openai.com', 'platform.openai.com'].includes(host)) return 'openai';
        if (scheme === 'cursor') return 'cursor';
        if ((scheme === 'https' && host === 'vscode.dev') || scheme === 'vscode') return 'copilot';
        if (scheme === 'windsurf') return 'windsurf';
        return null;
    },

    serverMetadata(): Record<string, unknown> {
        const issuer = OAuth.issuer();

        return {
            issuer,
            authorization_endpoint: `${issuer}/oauth/authorize`,
            token_endpoint: `${issuer}/oauth/token`,
            registration_endpoint: `${issuer}/oauth/register`,
            revocation_endpoint: `${issuer}/oauth/revoke`,
            response_types_supported: ['code'],
            response_modes_supported: ['query'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none'],
            revocation_endpoint_auth_methods_supported: ['none'],
            scopes_supported: Object.values(extensions().oauthAudiences()).flatMap((audience) => audience.scopes()),
            authorization_response_iss_parameter_supported: true,
            service_documentation: `https://docs.${String(config('app.domain') ?? '')}/`,
        };
    },

    resourceMetadata(workspace: Workspace, legacy = false): Record<string, unknown> {
        return {
            resource: OAuth.resource(workspace, legacy),
            authorization_servers: [OAuth.issuer()],
            scopes_supported: [...Scopes.ALL],
            bearer_methods_supported: ['header'],
            resource_name: 'ServerOS',
            resource_documentation: `https://docs.${String(config('app.domain') ?? '')}/`,
        };
    },
};
