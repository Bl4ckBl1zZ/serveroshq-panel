/**
 * App\Mcp\Scopes (app/Mcp/Scopes.php). The constants and normalise() live in
 * models/McpToken.ts (McpToken::issueKey needs them); this adds describe().
 */
import { normaliseScopes, Scopes as ScopeNames } from '@/server/models/McpToken';

export const Scopes = {
    ...ScopeNames,

    describe(): Record<string, { label: string; description: string }> {
        return {
            [ScopeNames.READ]: { label: 'See your workspace', description: 'Machines, services, monitors, status pages, workflows, backups, logs and activity.' },
            [ScopeNames.WRITE]: { label: 'Make changes', description: 'Deploy, restart, rename, organise, and change settings, as far as your role allows.' },
            [ScopeNames.COMMANDS]: { label: 'Run commands', description: 'Run shell commands inside your containers. Needs two-factor authentication.' },
        };
    },

    normalise(requested: string[] | string | null): string[] {
        return normaliseScopes(requested);
    },
};
