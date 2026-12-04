/**
 * app/Console/Commands/PruneDeploySources.php: `deploy-sources:prune`. Deletes uploaded projects
 * past their expiry (keeping one a live app still runs), and uploads that stopped.
 */
import fs from 'node:fs';
import { Command, type CommandContext } from '@/server/console/Command';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import { DeploySource } from '@/server/models/DeploySource';

export const signature = 'deploy-sources:prune';

export const description = 'Delete uploaded projects past their expiry, and uploads that stopped';

export async function handle(cmd: CommandContext): Promise<number> {
    let pruned = 0;

    const live = await liveTokens();

    await DeploySource.query()
        .where('expires_at', '<=', now())
        .each(async (source: DeploySource) => {
            if (live.has(source.token) && source.status === 'ready') {
                await source.forceFill({ expires_at: now().addHours(DeploySource.KEEP_HOURS) }).save();

                return;
            }

            fs.rmSync(source.directory(), { recursive: true, force: true });
            await source.delete();
            pruned++;
        });

    await DeploySource.query()
        .where('status', 'uploading')
        .where('updated_at', '<=', now().subMinutes(DeploySource.STALLED_MINUTES))
        .each(async (source: DeploySource) => {
            fs.rmSync(source.directory(), { recursive: true, force: true });
            await source.forceFill({ status: 'failed' }).save();
            pruned++;
        });

    cmd.info(`Pruned ${pruned} upload(s).`);

    return Command.SUCCESS;
}

async function liveTokens(): Promise<Set<string>> {
    const tokens = new Set<string>();
    const seen = new Set<string>();

    for await (const job of DaemonJob.query().where('kind', 'deploy').whereIn('state', ['queued', 'running', 'succeeded']).orderByDesc('created_at').lazy()) {
        const app = `${job.machine_id}|${job.service}`;
        if (job.state === 'succeeded') {
            if (seen.has(app)) continue;
            seen.add(app);
        }
        const command = (job.command ?? {}) as { job?: { repo?: unknown } };
        const match = /\/api\/deploy-sources\/([A-Za-z0-9]{48})\.git$/.exec(String(command.job?.repo ?? ''));
        if (match) tokens.add(match[1]);
    }

    return tokens;
}
