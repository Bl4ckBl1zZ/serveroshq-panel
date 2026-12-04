/**
 * App\Support\Mcp\OAuthAudience (app/Support/Mcp/OAuthAudience.php): who OAuth tokens are
 * for. The panel's own is WorkspaceAudience; packages add theirs (Extensions::addOAuthAudience).
 * consent() and approve() answer an OAuthConsent / OAuthGrant, or a response to send instead.
 */
import type { Request } from '@/server/http/Request';
import type { HttpResponse } from '@/server/http/responses';
import type { McpOAuthClient } from '@/server/models/McpOAuthClient';
import type { User } from '@/server/models/User';
import type { OAuthConsent } from './OAuthConsent';
import type { OAuthGrant } from './OAuthGrant';

export abstract class OAuthAudience {
    /** Stored with codes and tokens: changing it breaks every existing token. */
    abstract key(): string;
    abstract scopes(): string[];
    abstract describe(): Record<string, { label: string; description: string }>;
    abstract normalise(requested: string | string[] | null): string[];
    abstract claims(resource: unknown): boolean | Promise<boolean>;
    abstract consent(req: Request, user: User, resource: unknown): Promise<OAuthConsent | HttpResponse> | OAuthConsent | HttpResponse;
    abstract approve(user: User, pending: Record<string, unknown>, choices: Record<string, unknown>): Promise<OAuthGrant | HttpResponse> | OAuthGrant | HttpResponse;
    approved(_user: User, _client: McpOAuthClient, _grant: OAuthGrant): void | Promise<void> {}
}
