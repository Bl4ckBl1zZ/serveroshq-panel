/**
 * App\Support\Deploys\AppCommits (app/Support/Deploys/AppCommits.php): the exact commit a
 * branch, tag or commit of an app's repository stands for now. GitHub and other HTTPS hosts are
 * asked by the panel; an SSH repository is asked by the machine, with the app's deploy key.
 */
import { app } from '@/server/laravel/container';
import { config } from '@/server/laravel/config';
import { ToolError } from '@/server/mcp/ToolError';
import { RefResolver } from '@/server/mcp/tools/Deploy/RefResolver';
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { DeployRequest } from './DeployRequest';
import { GitRemote } from './GitRemote';
import { isRecord, pregMatch } from './php';

type Bag = Record<string, unknown>;

export class AppCommits {
    static readonly KEY = 'App\\Support\\Deploys\\AppCommits';

    constructor(
        private readonly refs: RefResolver,
        private readonly queue: DaemonJobQueue,
    ) {}

    static make(): AppCommits {
        return app.make<AppCommits>(AppCommits.KEY, () => new AppCommits(RefResolver.make(), DaemonJobQueue.make()));
    }

    /** @throws RuntimeException (or ToolError) with a message for the person */
    async resolve(machine: Machine, user: User, appName: string, spec: Bag, ref: string | null): Promise<{ commit: string; ref: string | null }> {
        const repo = String(spec.repo ?? '');
        ref = ref === null || ref.trim() === '' ? null : ref.trim();
        if (ref !== null && pregMatch(DeployRequest.COMMIT_PATTERN, ref)) return { commit: ref.toLowerCase(), ref: null };
        if (repo === '' || repo.includes('/api/deploy-sources/')) throw new RuntimeException('This app has no repository to fetch a commit from.');

        if (!GitRemote.isSsh(repo)) {
            const resolved = await this.refs.resolve(repo, ref, await machine.related<Workspace>('workspace'));
            return { commit: resolved.commit, ref: resolved.ref };
        }

        if (!DaemonJobQueue.canResolveRef(machine)) {
            throw new RuntimeException(`${machine.name}’s daemon is too old to look up commits of this repository. It updates itself, or run “sudo serverosd update” on the server.`);
        }
        if (ref !== null && !pregMatch(GitRemote.REF_PATTERN, ref)) throw new ToolError('Give a branch, a tag or a full 40-character commit.');
        const reason = await this.queue.unavailable(machine, 'deploy');
        if (reason !== null) throw new RuntimeException(reason);
        const command: Bag = { type: 'resolve_ref', service: appName, repo };
        if (ref !== null) command.ref = ref;
        const job = await this.queue.queue(machine, user, 'resolve_ref', command, appName, 60);

        const deadline = Date.now() + Math.trunc(Number(config('daemon.short_job_wait_secs', 20) ?? 0)) * 1000;
        while (['queued', 'running'].includes(job.state) && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 500));
            await job.refresh();
        }

        return AppCommits.answer(job);
    }

    private static answer(job: DaemonJob): { commit: string; ref: string | null } {
        const result = isRecord(job.result) ? job.result : null;
        const commit = result?.commit ?? null;
        if (job.state === 'succeeded' && typeof commit === 'string' && pregMatch(DeployRequest.COMMIT_PATTERN, commit)) {
            return { commit: commit.toLowerCase(), ref: typeof result?.ref === 'string' ? result.ref : null };
        }
        if (['queued', 'running'].includes(job.state)) throw new RuntimeException('The machine didn’t answer in time. Try again in a moment.');
        const error = isRecord(job.error) ? job.error : null;

        throw new RuntimeException(typeof error?.message === 'string' ? error.message : 'The machine couldn’t read the repository.');
    }
}
