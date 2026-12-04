/**
 * App\Support\Fixes\FixAllowance (app/Support/Fixes/FixAllowance.php): how many
 * investigations a workspace may start this hour, and a short burst limit.
 */
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { AgentFix } from '@/server/models/AgentFix';
import type { Workspace } from '@/server/models/Workspace';
import { AiFeatures } from '@/server/support/Ai/AiFeatures';
import { AiProviders } from '@/server/support/Ai/AiProviders';

export class FixAllowance {
    static readonly PER_HOUR = 20;
    static readonly PER_HOUR_OWN_KEY = 100;
    static readonly BURST = 5;
    static readonly BURST_SECONDS = 60;

    static async for(workspace: Workspace): Promise<{ used: number; limit: number; ownKey: boolean; ownKeyLimit: number; resetsAt: string | null }> {
        const ownKey = (await AiProviders.make().forFeature(workspace, AiFeatures.FIXES)).own;
        const limit = ownKey ? FixAllowance.PER_HOUR_OWN_KEY : FixAllowance.PER_HOUR;
        const since = now().subHour();
        const used = await AgentFix.query().where('workspace_id', workspace.id).where('created_at', '>', since).count();

        let resetsAt: string | null = null;
        if (used >= limit) {
            const oldest = await AgentFix.query()
                .where('workspace_id', workspace.id)
                .where('created_at', '>', since)
                .orderBy('created_at')
                .skip(used - limit)
                .value('created_at');
            resetsAt = oldest !== null && oldest !== undefined ? Carbon.parse(oldest as string).addHour().toIso8601String() : null;
        }

        return { used, limit, ownKey, ownKeyLimit: FixAllowance.PER_HOUR_OWN_KEY, resetsAt };
    }

    static async refuse(workspace: Workspace): Promise<string | null> {
        const allowance = await FixAllowance.for(workspace);
        if (allowance.used >= allowance.limit) {
            const at = allowance.resetsAt !== null ? Carbon.parse(allowance.resetsAt).format('H:i') : null;

            return (
                `You’ve used this hour’s ${allowance.limit} investigations.` +
                (at !== null ? ` You can ask again at ${at} UTC.` : ' You can ask again soon.') +
                (allowance.ownKey ? '' : ` Connect your own AI key in Settings › AI and MCP for ${FixAllowance.PER_HOUR_OWN_KEY} an hour.`)
            );
        }

        const key = `fixes:start:${workspace.id}`;
        if (await RateLimiter.tooManyAttempts(key, FixAllowance.BURST)) {
            const wait = Math.max(1, await RateLimiter.availableIn(key));

            return `That’s a lot at once. You can ask again in ${wait} ` + (wait === 1 ? 'second' : 'seconds') + '.';
        }
        await RateLimiter.hit(key, FixAllowance.BURST_SECONDS);

        return null;
    }
}
