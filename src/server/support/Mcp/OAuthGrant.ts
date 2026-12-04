/** App\Support\Mcp\OAuthGrant: what an approval grants: scopes, the resource, and the workspace. */
import type { Workspace } from '@/server/models/Workspace';

export class OAuthGrant {
    constructor(
        readonly scopes: string[],
        readonly resource: string,
        readonly workspace: Workspace | null = null,
    ) {}
}
