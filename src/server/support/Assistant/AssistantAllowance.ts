/**
 * App\Support\Assistant\AssistantAllowance (app/Support/Assistant/AssistantAllowance.php):
 * how many Ask AI messages a workspace has left this hour.
 */
import { RateLimiter } from '@/server/laravel/rateLimiter';
import type { Workspace } from '@/server/models/Workspace';
import { AiFeatures } from '@/server/support/Ai/AiFeatures';
import { AiProviders } from '@/server/support/Ai/AiProviders';

export class AssistantAllowance {
    static readonly phpClass = 'App\\Support\\Assistant\\AssistantAllowance';

    static readonly PER_HOUR = 30;
    static readonly PER_HOUR_OWN_KEY = 150;
    static readonly MAX_TURNS = 12;
    static readonly MAX_TOOL_CALLS = 20;

    static async for(workspace: Workspace): Promise<{ used: number; limit: number; ownKey: boolean; resetsIn: number | null }> {
        const ownKey = (await AiProviders.make().forFeature(workspace, AiFeatures.ASSISTANT)).own;
        const limit = ownKey ? AssistantAllowance.PER_HOUR_OWN_KEY : AssistantAllowance.PER_HOUR;
        const key = AssistantAllowance.key(workspace);
        const used = Math.min(limit, await RateLimiter.attempts(key));

        return { used, limit, ownKey, resetsIn: used > 0 ? await RateLimiter.availableIn(key) : null };
    }

    static async take(workspace: Workspace): Promise<string | null> {
        const allowance = await AssistantAllowance.for(workspace);
        if (allowance.used >= allowance.limit) {
            const minutes = Math.max(1, Math.ceil((allowance.resetsIn ?? 60) / 60));

            return (
                `You’ve used this hour’s ${allowance.limit} messages to Ask AI. You can ask again in ${minutes} ` +
                (minutes === 1 ? 'minute' : 'minutes') +
                '.' +
                (allowance.ownKey ? '' : ` Connect your own AI key in Settings › AI and MCP for ${AssistantAllowance.PER_HOUR_OWN_KEY} an hour.`)
            );
        }
        await RateLimiter.hit(AssistantAllowance.key(workspace), 3600);

        return null;
    }

    private static key(workspace: Workspace): string {
        return `assistant:hour:${workspace.id}`;
    }
}
