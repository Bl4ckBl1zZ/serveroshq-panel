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

    // By id, not offset pages: each source drops out of the query once it's handled.
    const expired = now();
    for (let after = 0; ; ) {
        const sources = await DeploySource.query().where('expires_at', '<=', expired).where('id', '>', after).orderBy('id').limit(1000).get();
        for (const source of sources) {
            if (live.has(source.token) && source.status === 'ready') {
                await source.forceFill({ expires_at: now().addHours(DeploySource.KEEP_HOURS) }).save();

                continue;
            }

            fs.rmSync(source.directory(), { recursive: true, force: true });
            await source.delete();
            pruned++;
        }
        if (sources.length < 1000) break;
        after = sources[sources.length - 1].id;
    }

    const stalled = now().subMinutes(DeploySource.STALLED_MINUTES);
    for (let after = 0; ; ) {
        const sources = await DeploySource.query().where('status', 'uploading').where('updated_at', '<=', stalled).where('id', '>', after).orderBy('id').limit(1000).get();
        for (const source of sources) {
            fs.rmSync(source.directory(), { recursive: true, force: true });
            await source.forceFill({ status: 'failed' }).save();
            pruned++;
        }
        if (sources.length < 1000) break;
        after = sources[sources.length - 1].id;
    }

    cmd.info(`Pruned ${pruned} upload(s).`);

    return Command.SUCCESS;
}

async function liveTokens(): Promise<Set<string>> {
    const tokens = new Set<string>();
    const seen = new Set<string>();

    for await (const job of DaemonJob.query().where('kind', 'deploy').whereIn('state', ['queued', 'running', 'succeeded']).orderByDesc('created_at').select('id', 'machine_id', 'service', 'state', 'command').lazy(200)) {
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
