/** App\Mcp\Tools\Deploy\DetectRepository (detect_repository). */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { ValidationException } from '@/server/laravel/validation';
import type { Machine } from '@/server/models/Machine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { GitRemote } from '@/server/support/Deploys/GitRemote';
import { blank, filled } from '@/server/support/Deploys/php';
import { RepositoryDetector } from '@/server/support/ServiceTemplates/RepositoryDetector';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { McpContext } from '../../McpContext';
import { ToolError } from '../../ToolError';
import { DeployTool } from './DeployTool';
import { Deploys } from './Deploys';
import { ListTemplates } from './ListTemplates';
import { RefResolver } from './RefResolver';

type Bag = Record<string, unknown>;

export class DetectRepository extends DeployTool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\DetectRepository';
    protected readonly toolName = 'detect_repository';

    override permission(): WorkspacePermission {
        return WorkspacePermission.ManageMachines;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            repository: ['required', 'string', 'max:500'],
            branch: ['sometimes', 'nullable', 'string', 'max:255'],
            machine: ['sometimes', 'nullable', Deploys.reference()],
            name: ['sometimes', 'nullable', 'string', 'max:63', 'regex:' + DeployRequest.SERVICE_PATTERN],
        } as never);
        const machine = filled(data.machine ?? null) ? await context.machine(data.machine) : null;

        let repository = String(data.repository).trim();
        if (!RepositoryDetector.onGitHub(repository)) {
            return this.answer(await this.onMachine(context, machine, repository, (data.branch as string | null | undefined) ?? null, (data.name as string | null | undefined) ?? null));
        }
        if (filled(data.branch ?? null)) {
            const branch = String(data.branch).trim();
            if (!RefResolver.validRef(branch)) throw new ToolError('branch must be a branch or tag name, like main or v1.2.0.');
            if (repository.includes('/tree/')) throw new ToolError('The link already names a branch (/tree/…): leave out branch, or give the plain repository link.');
            repository = repository.replace(/(\.git)?\/?$/, '');
            repository = (repository.includes('github.com') ? repository : `https://github.com/${repository}`) + `/tree/${branch}`;
        }

        let found: Bag;
        try {
            found = await RepositoryDetector.make().detect(repository, context.workspace, machine === null || DaemonJobQueue.canDeployBuild(machine));
        } catch (e) {
            if (e instanceof ValidationException) throw new ToolError(Deploys.explain(e));
            throw e;
        }

        return this.answer(found);
    }

    /** A repository on another host, read by the machine (repo_inspect). */
    private async onMachine(context: McpContext, machine: Machine | null, repository: string, branch: string | null, name: string | null): Promise<Bag> {
        if (machine === null) throw new ToolError('This repository isn’t on GitHub, so the machine you’ll deploy to reads it: give machine.');
        if (!DaemonJobQueue.canDeployBuild(machine)) {
            throw new ToolError(
                `${machine.name}’s daemon is too old to read repositories on other hosts. It updates itself, or run “sudo serverosd update” on the server. Until then, pick a template yourself (list_templates kind=app) and deploy with deploy_template.`,
            );
        }
        const [repo, ref, baseDir] = GitRemote.link(repository);
        if (GitRemote.isSsh(repo) && blank(name)) throw new ToolError('An SSH repository is read with the app’s deploy key: give name, the app it’s for.');
        if (!GitRemote.isSsh(repo)) await Deploys.check(() => DeployRequest.assertPublicRepo(repo));
        const queue = DaemonJobQueue.make();
        const reason = await queue.unavailable(machine, 'deploy');
        if (reason !== null) throw new ToolError(reason);
        const job = Object.fromEntries(
            Object.entries({ type: 'repo_inspect', service: name, repo, ref: branch ?? ref, base_dir: baseDir }).filter(([, v]) => v !== null && v !== undefined && v !== ''),
        );
        let record = await context.within(() => queue.queue(machine, context.user, 'repo_inspect', job, name, 180));
        record = await context.waitForJob(record, McpContext.MAX_WAIT_SECONDS);
        if (record.state !== 'succeeded') {
            const error = record.error as Bag | null;
            throw new ToolError(
                ['queued', 'running'].includes(record.state)
                    ? 'The machine is still reading it. Ask again in a minute.'
                    : 'The machine couldn’t read it: ' + (error !== null && typeof error === 'object' && typeof error.message === 'string' ? error.message : 'it failed.'),
            );
        }
        const result = record.result;

        return RepositoryDetector.make().fromInspect(result !== null && typeof result === 'object' ? (result as Bag) : {}, repo, baseDir);
    }

    private answer(found: Bag): Bag {
        const catalog = ServiceTemplateCatalog.make();
        const template = found.template !== null && found.template !== undefined ? catalog.find(String(found.template)) : null;

        return {
            ...found,
            suggestedName: DetectRepository.serviceName(String(found.repo ?? '')) || 'app',
            templateInfo: template === null ? null : { ...ListTemplates.row(template), healthPath: template.health },
            appTemplates: template === null ? [...catalog.all().values()].filter((t) => t.isApp()).map((t) => t.slug) : null,
            next:
                template !== null
                    ? `Deploy it with deploy_template: template=${template.slug}, repo=${String(found.repo)}, ref=${String(found.commit ?? '')}` +
                      (found.composeFile !== null && found.composeFile !== undefined ? `, compose_file=${String(found.composeFile)}` : '') +
                      (found.baseDir !== null && found.baseDir !== undefined && found.template !== 'compose-file' ? `, base_dir=${String(found.baseDir)}` : '') +
                      (found.port !== null && found.port !== undefined ? `, port=${String(found.port)}` : '') +
                      `. Ask the person which machine, the name and the domain if they haven’t said; list_templates with template=${template.slug} shows its settings.`
                    : 'No template matched' +
                      (found.needsUpdate !== null && found.needsUpdate !== undefined ? ' (' + String(found.needsUpdate) + ')' : '') +
                      '. If it has its own Dockerfile somewhere, use template=custom-dockerfile, or template=compose-file with compose_file for its own Compose file; otherwise choose one of appTemplates with the person.',
        };
    }

    static serviceName(repo: string): string {
        const parts = repo.replace(/\.git$/, '').split('/');
        let name = (parts[parts.length - 1] ?? '').toLowerCase();
        name = name.replace(/[^a-z0-9-]+/g, '-');
        name = name.replace(/^[^a-z]+|-+$/g, '');

        return name.slice(0, 63);
    }
}
