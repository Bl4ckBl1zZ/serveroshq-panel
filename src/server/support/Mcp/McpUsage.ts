/**
 * App\Support\Mcp\McpUsage (app/Support/Mcp/McpUsage.php): AI tool calls per workspace and
 * month (`mcp_usage`), plus the packs bought for the month (`mcp_call_packs`).
 *
 * claim() is one conditional UPDATE (`calls < limit`), judged by the rows it changed, so
 * calls claimed at the same time, from several processes, never go past the limit.
 */
import { sql } from 'kysely';
import { db, driver } from '@/server/db';
import { Currency } from '@/server/enums/Currency';
import { now } from '@/server/laravel/clock';
import type { Carbon } from '@/server/laravel/carbon';
import { McpCallPack } from '@/server/models/McpCallPack';
import type { Workspace } from '@/server/models/Workspace';
import { prices } from '@/server/support/Extensions/Prices';

export interface McpUsageSummary {
    used: number;
    included: number | null;
    extra: number;
    limit: number | null;
    unlimited: boolean;
    resetsAt: string;
    packCalls: number;
    packPrice: number | null;
    currency: string;
    maxPacks: number;
}

/** Laravel's datetime column format. */
const stamp = (c: Carbon): string => c.format('Y-m-d H:i:s');

export const McpUsage = {
    PACK_CALLS: 1000,
    MAX_PACKS: 10,

    period(): string {
        return now().utc().format('Y-m');
    },

    resetsAt(): Carbon {
        return now().utc().startOfMonth().addMonth();
    },

    async used(workspace: Workspace): Promise<number> {
        const row = await db().selectFrom('mcp_usage').select('calls').where('workspace_id', '=', workspace.id).where('period', '=', McpUsage.period()).executeTakeFirst();
        return Math.trunc(Number(row?.calls ?? 0));
    },

    async extra(workspace: Workspace): Promise<number> {
        return Math.trunc(await McpCallPack.query().where('workspace_id', workspace.id).where('period', McpUsage.period()).sum('calls'));
    },

    async limit(workspace: Workspace): Promise<number | null> {
        const included = workspace.mcpCallLimit();
        return included === null ? null : included + (await McpUsage.extra(workspace));
    },

    async claim(workspace: Workspace): Promise<string | null> {
        const period = McpUsage.period();
        const at = stamp(now());
        const limit = await McpUsage.limit(workspace);

        const insert = db().insertInto('mcp_usage').values({ workspace_id: workspace.id, period, calls: 0, created_at: at, updated_at: at });
        await (driver() === 'pgsql' ? insert.onConflict((oc) => oc.doNothing()) : driver() === 'sqlite' ? insert.orIgnore() : insert.ignore()).execute();

        let update = db()
            .updateTable('mcp_usage')
            .set({ calls: sql`calls + 1`, updated_at: at })
            .where('workspace_id', '=', workspace.id)
            .where('period', '=', period);
        if (limit !== null) update = update.where('calls', '<', limit);
        const result = await update.executeTakeFirst();

        return Number(result.numUpdatedRows) === 1 ? period : null;
    },

    async release(workspace: Workspace, period: string): Promise<void> {
        await db()
            .updateTable('mcp_usage')
            .set({ calls: sql`calls - 1`, updated_at: stamp(now()) })
            .where('workspace_id', '=', workspace.id)
            .where('period', '=', period)
            .where('calls', '>', 0)
            .execute();
    },

    async summary(workspace: Workspace, currency: Currency = Currency.GBP): Promise<McpUsageSummary> {
        const included = workspace.mcpCallLimit();
        const extra = await McpUsage.extra(workspace);

        return {
            used: await McpUsage.used(workspace),
            included,
            extra,
            limit: included === null ? null : included + extra,
            unlimited: included === null,
            resetsAt: McpUsage.resetsAt().toIso8601String(),
            packCalls: McpUsage.PACK_CALLS,
            packPrice: await prices().mcpPack(currency),
            currency,
            maxPacks: McpUsage.MAX_PACKS,
        };
    },
};
