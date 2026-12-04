/** App\Mcp\Tools\Deploy\DeployNewVersion (deploy_new_version). */
import { AppCommits } from '@/server/support/Deploys/AppCommits';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { GitRemote } from '@/server/support/Deploys/GitRemote';
import { filled, isRuntimeException } from '@/server/support/Deploys/php';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { Scopes } from '../../Scopes';
import { ToolError } from '../../ToolError';
import { DeployTool } from './DeployTool';
import { Deploys } from './Deploys';

const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : v !== null && typeof v === 'object' ? Object.values(v) : []);

export class DeployNewVersion extends DeployTool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\DeployNewVersion';
    protected readonly toolName = 'deploy_new_version';
    private readonly deploys = Deploys.make();

    override scope(): string {
        return Scopes.WRITE;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(
            args,
            {
                machine: ['required', Deploys.reference()],
                app: ['required', Deploys.reference()],
                ref: ['sometimes', 'nullable', 'string', 'max:255'],
                repo: ['sometimes', 'nullable', 'string', 'url', 'max:500'],
                wait: Deploys.waitRules(),
            } as never,
            { 'repo.url': 'repo must be a URL, like https://github.com/you/app.git.' },
        );

        const machine = await context.machine(data.machine);
        const app = await Deploys.appName(context, machine, data.app);

        const last = await AppDeploys.spec(machine, app);
        if (last === null || AppDeploys.isImage(last)) {
            throw new ToolError(
                `${app} on ${machine.name} wasn’t deployed from code, so it has no code to replace. Ready-made stacks and images are redeployed with redeploy_app, or deployed again with deploy_template.`,
            );
        }

        await this.deploys.requireAvailable(machine);
        const busy = await AppDeploys.busy(machine, app);
        if (busy !== null) throw new ToolError(`${app} is deploying now (job ${busy.id}). Wait for it to finish first.`);

        const current = String(last.repo ?? '');
        let repo = filled(data.repo ?? null) ? String(data.repo).trim() : null;
        if (repo === null) {
            if (Deploys.fromUpload(current)) {
                throw new ToolError(
                    `${app}’s code was uploaded as a .zip, so there’s no repository to fetch a new version from. Upload the new version on its page in the dashboard (` +
                        context.url(`/machines/${machine.id}/services/app:${app}`) +
                        '), or give repo: an HTTPS Git repository (public, or a private GitHub one the workspace has connected) to build it from instead.',
                );
            }
            repo = current;
        }
        const target = repo;
        if (!GitRemote.isSsh(target) || target !== current) await Deploys.check(() => DeployRequest.assertPublicRepo(target));

        const ref = (data.ref as string | null | undefined) ?? (target === current ? AppDeploys.branch(machine, app) : null);
        let resolved: { commit: string; ref: string | null };
        try {
            resolved = await AppCommits.make().resolve(machine, context.user, app, { ...last, repo: target }, ref);
        } catch (e) {
            if (isRuntimeException(e)) throw new ToolError(e.message);
            throw e;
        }
        const live = String((await AppReleases.live(machine))[app] ?? '').toLowerCase();
        if (live !== '' && resolved.commit.startsWith(live) && target === current) {
            throw new ToolError(`${app} is already running ${live.slice(0, 7)}` + (resolved.ref !== null ? ` (the latest on ${resolved.ref})` : '') + '. To deploy the same version again, use redeploy_app.');
        }

        const spec: Record<string, unknown> = { ...last, repo: target, commit: resolved.commit };
        let job = await this.deploys.deploy(context, machine, spec);
        job = await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0)));

        return {
            jobId: job.id,
            state: job.state,
            machine: { id: machine.id, name: machine.name },
            app,
            repo: target,
            ref: resolved.ref,
            commit: resolved.commit,
            previousCommit: live === '' ? null : live,
            domains: listOf(spec.domains),
            job: await Present.job(job, 20),
            deploymentsUrl: context.url(`/machines/${machine.id}?job=${job.id}`),
            next: 'The new version builds beside the live one and takes over once it passes its health check. Follow it with get_job (id ' + job.id + ') or list_deploys.',
        };
    }
}
