/**
 * app/Console/Commands/PruneLogs.php: `logs:prune`, hourly. Service log lines past the
 * workspace's retention (in its own store when it asks for pruning), activity, account
 * events, staff actions and View as history, usage samples, traffic and spent MCP access.
 */
import { Command, type CommandContext } from '@/server/console/Command';
import { purgeConnection } from '@/server/db/connections';
import { now } from '@/server/laravel/clock';
import { AccountEvent } from '@/server/models/AccountEvent';
import { Activity } from '@/server/models/Activity';
import { AdminAction } from '@/server/models/AdminAction';
import { ImpersonationSession } from '@/server/models/ImpersonationSession';
import { LogEntry } from '@/server/models/LogEntry';
import type { Machine } from '@/server/models/Machine';
import { MachineSample } from '@/server/models/MachineSample';
import { McpOAuthClient } from '@/server/models/McpOAuthClient';
import { McpOAuthCode } from '@/server/models/McpOAuthCode';
import { McpToken } from '@/server/models/McpToken';
import { McpToolCall } from '@/server/models/McpToolCall';
import { ServiceSample } from '@/server/models/ServiceSample';
import { TrafficRollup } from '@/server/models/TrafficRollup';
import { Workspace } from '@/server/models/Workspace';
import { WorkspaceLogStore } from '@/server/models/WorkspaceLogStore';
import type { Builder } from '@/server/orm/Builder';
import { isDatabaseError } from '@/server/http/controllers/LogController';
import { LogCounts } from '@/server/support/Logs/LogCounts';
import { LogStore } from '@/server/support/Logs/LogStore';

export const signature = 'logs:prune';

export const description =
    "Delete service log lines older than each workspace's plan keeps them, activity past the plan's 90 to 365 days, account events past a year (failed sign-ins past 90 days), staff actions and View as history past two years, machine usage history older than 30 days, service usage readings past a day (thinned to one a minute after an hour), site traffic minutes past two days and hours past 90 days, and spent MCP access";

async function chunkById(size: number, callback: (workspaces: Workspace[]) => Promise<void>, columns: string[] = []): Promise<void> {
    let after = 0;
    for (;;) {
        const query = Workspace.query();
        if (columns.length > 0) query.select(...columns);
        const workspaces = await query.where('id', '>', after).orderBy('id').limit(size).get();
        if (workspaces.length === 0) return;
        await callback(workspaces);
        after = workspaces[workspaces.length - 1].id;
        if (workspaces.length < size) return;
    }
}

export async function handle(cmd: CommandContext): Promise<number> {
    let deleted = 0;
    const own = new Map<number, boolean>();
    for (const store of await WorkspaceLogStore.query().where('enabled', true).get()) own.set(store.workspace_id, store.prune);

    await chunkById(100, async (workspaces) => {
        for (const workspace of workspaces) {
            const machines = (await workspace.machines().select('id', 'workspace_id').get()) as Machine[];
            const ids = machines.map((machine) => machine.id);
            if (ids.length === 0 || (own.has(workspace.id) && !own.get(workspace.id))) continue;

            const cutoff = now().subDays(workspace.logRetentionDays()).getTimestampMs();
            const connection = await LogStore.connection(workspace);
            const external = await LogStore.isExternal(workspace);

            try {
                deleted += await LogEntry.query().onConnection(connection).whereIn('machine_id', ids).where('logged_at', '<', cutoff).delete();
                await LogCounts.prune(ids, cutoff, connection);
            } catch (e) {
                if (!external || !isDatabaseError(e)) throw e;
                await LogStore.markUnreachable(workspace, e);
                cmd.warn(`Couldn't reach workspace ${workspace.id}'s log database: ${LogStore.reason(e)}`);
            } finally {
                if (external) await purgeConnection(connection);
            }
        }
    });

    cmd.info(`Deleted ${deleted} log lines.`);

    let activity = 0;
    await chunkById(200, async (workspaces) => {
        const groups = new Map<number, number[]>();
        for (const workspace of workspaces) {
            const days = workspace.activityRetentionDays();
            groups.set(days, [...(groups.get(days) ?? []), workspace.id]);
        }
        for (const [days, ids] of groups) {
            activity += await Activity.query().whereIn('workspace_id', ids).where('created_at', '<', now().subDays(days)).delete();
        }
        // Like PHP's select(['id', 'plan']): without the trial columns a workspace on trial keeps
        // activity as long as no plan does.
    }, ['id', 'plan']);
    cmd.info(`Deleted ${activity} activity entries.`);

    const account = await AccountEvent.prune();
    cmd.info(`Deleted ${account} account events.`);

    const staff = await AdminAction.query().where('created_at', '<', now().subDays(AdminAction.KEEP_DAYS)).delete();
    const viewAs = await ImpersonationSession.prune();
    cmd.info(`Deleted ${staff} staff actions and ${viewAs} View as sessions and pages.`);

    const samples = await MachineSample.query().where('ts', '<', now().subDays(MachineSample.KEEP_DAYS).getTimestamp()).delete();
    cmd.info(`Deleted ${samples} machine usage minutes.`);

    const serviceSamples = await ServiceSample.prune();
    cmd.info(`Deleted ${serviceSamples} service usage readings.`);

    await TrafficRollup.rollUp();
    const traffic = await TrafficRollup.prune();
    cmd.info(`Deleted ${traffic} site traffic minutes and hours.`);

    const calls = await McpToolCall.query().where('created_at', '<', now().subDays(McpToolCall.KEEP_DAYS)).delete();
    await McpOAuthCode.query().where('expires_at', '<', now().subDay()).delete();
    const ended = now().subDays(30);
    const tokens = await McpToken.query()
        .where((q: Builder<McpToken>) =>
            q.where('revoked_at', '<', ended).orWhere((w: Builder<McpToken>) => w.where('kind', 'oauth').where('refresh_expires_at', '<', ended)),
        )
        .delete();
    await McpOAuthClient.query().where('created_at', '<', ended).doesntHave('tokens').doesntHave('codes').delete();
    cmd.info(`Deleted ${calls} MCP calls and ${tokens} ended MCP connections.`);

    return Command.SUCCESS;
}
