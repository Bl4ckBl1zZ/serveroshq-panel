/**
 * App\Support\Metrics\MetricsTokens (app/Support/Metrics/MetricsTokens.php): tokens that can
 * read a workspace's metrics and nothing else (their own audience, `som_` prefix).
 */
import { Str } from '@/server/laravel/str';
import { McpToken } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

export class MetricsTokens {
    static readonly AUDIENCE = 'metrics';

    static readonly SCOPE = 'metrics:read';

    static readonly PREFIX = 'som_';

    static readonly MAX = 10;

    static async issue(workspace: Workspace, user: User, name: string): Promise<[McpToken, string]> {
        const secret = MetricsTokens.PREFIX + Str.random(40);
        const token = await McpToken.query().create({
            audience: MetricsTokens.AUDIENCE,
            workspace_id: workspace.id,
            user_id: user.id,
            kind: 'key',
            name,
            scopes: [MetricsTokens.SCOPE],
            token_hash: McpToken.hash(secret),
            token_prefix: secret.slice(0, 12),
        });

        return [token, secret];
    }

    static async find(secret: string | null): Promise<McpToken | null> {
        if (secret === null || !secret.startsWith(MetricsTokens.PREFIX)) return null;
        const token = await McpToken.query()
            .where('token_hash', McpToken.hash(secret))
            .where('audience', MetricsTokens.AUDIENCE)
            .scope('active')
            .with('workspace')
            .first();

        return token !== null && token.allows(MetricsTokens.SCOPE) ? token : null;
    }

    static async active(workspace: Workspace, ids: number[]): Promise<McpToken[]> {
        return McpToken.query()
            .where('workspace_id', workspace.id)
            .where('audience', MetricsTokens.AUDIENCE)
            .whereIn('id', ids)
            .scope('active')
            .orderByDesc('id')
            .get();
    }
}
