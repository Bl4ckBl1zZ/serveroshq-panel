/**
 * App\Http\Controllers\MachineDeployController (app/Http/Controllers/MachineDeployController.php).
 *
 *   __invoke  POST {workspace}/machines/{machine}/deploy        workspace.machines.deploy        #[Audited]
 *   taken     GET  {workspace}/machines/{machine}/deploy/taken  workspace.machines.deploy.taken
 *   templates GET  {workspace}/machines/{machine}/deploy/templates  workspace.machines.deploy.templates
 *
 * A deploy from a repository (the repository's own Dockerfile) or from a template; both go
 * through DeployRequest's checks, then DaemonJobQueue::deploy.
 */
import { Gate } from '@/server/auth/gate';
import { config } from '@/server/laravel/config';
import { ValidationException } from '@/server/laravel/validation';
import { ToolError } from '@/server/mcp/ToolError';
import { RefResolver, type ResolvedRef } from '@/server/mcp/tools/Deploy/RefResolver';
import { AppInstall } from '@/server/models/AppInstall';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { BuildSettings } from '@/server/support/Deploys/BuildSettings';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { GitRemote } from '@/server/support/Deploys/GitRemote';
import { filled, pregMatch } from '@/server/support/Deploys/php';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { Placement } from '@/server/support/Projects/Placement';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { TemplateDeployment } from '@/server/support/ServiceTemplates/TemplateDeployment';
import type { Request } from '../Request';
import { abortUnless, json, type JsonResponse } from '../responses';
import type { Handler } from '../types';

type Bag = Record<string, unknown>;

export const audit: ControllerAudit = { __invoke: Audited, taken: NotAudited('Reads what the deploy dialog needs to know') };

const REF_RULES = ['nullable', 'string', 'max:255'];

export const __invoke: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const queue = DaemonJobQueue.make();
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    const reason = await queue.unavailable(machine, 'deploy');
    if (reason !== null) {
        return json({ error: reason }, config('daemon.commands_enabled') ? 409 : 503);
    }

    if (req.filled('template')) {
        return deployTemplate(req, workspace, machine, queue);
    }

    const domain = req.input('domain');
    if (typeof domain === 'string') req.merge({ domain: DeployRequest.bareDomain(domain) });

    const data = await req.validate(
        {
            ...DeployRequest.gitRules(),
            commit: REF_RULES,
            branch: ['sometimes', 'nullable', 'string', 'max:200', `regex:${GitRemote.REF_PATTERN}`],
            build: ['sometimes', 'nullable', 'array'],
            ...BuildSettings.rules('build.'),
            ...BuildSettings.flagRules(),
        } as never,
        BuildSettings.messages('build.'),
    );

    const repo = String(data.repo);
    const commitGiven = (data.commit ?? null) as string | null;
    DeployRequest.assertRepo(repo, commitGiven);
    DeployRequest.assertWildcard(machine, (data.domain ?? null) as string | null, truthy(data.wildcard ?? false));
    DeployRequest.assertBaseDir(machine, (data.base_dir ?? null) as string | null);
    await DeployRequest.assertDocker(machine, req.user<User>());
    await DeployRequest.assertDomainFree(machine, (data.domain ?? null) as string | null, String(data.service));
    const proxy = DeployRequest.proxy(machine, (data.domain ?? null) as string | null, (data.proxy ?? null) as string | null);
    const https = DeployRequest.https(machine, (data.domain ?? null) as string | null, data.https ?? null);
    const resolved = await resolveCommit(repo, (data.commit ?? data.branch ?? null) as string | null, workspace);
    data.commit = resolved.commit;

    let job = DeployRequest.withBaseDir(DeployRequest.withHttps(DeployRequest.withProxy(DeployRequest.gitJob(data), proxy), https), (data.base_dir ?? null) as string | null);
    job = await DeployRequest.gitBuild(machine, job, data);
    const response = await dispatch(req, machine, queue, job);
    if (response.status === 202) {
        await AppDeploys.rememberBranch(machine, String(data.service), branchOf(data, resolved));
    }

    return response.status === 202
        ? json({ ...(response.data as Bag), commit: data.commit, appUrl: appUrl(workspace, machine, String(data.service)) }, 202)
        : response;
};

/** The templates to deploy on this machine, for a deploy dialog opened from anywhere, like a file dropped on the dashboard. */
export const templates: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    return json({ templates: await ServiceTemplateCatalog.make().toPageProps(machine) });
};

export const taken: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const build = DaemonJobQueue.canDeployBuild(machine);
    const machines = (await workspace.machines().orderBy('name').get()) as Machine[];

    return json({
        ...(await Placement.taken(machine)),
        proxy: machine.proxy ?? null,
        canChooseProxy: DaemonJobQueue.canChooseProxy(machine),
        canUseExternalProxy: DaemonJobQueue.canUseExternalProxy(machine),
        canChooseHttps: DaemonJobQueue.canChooseHttps(machine),
        canDeployBuild: build,
        canInspect: build && DaemonJobQueue.canResolveRef(machine),
        docker: {
            installed: machine.hasDocker(),
            canInstall: build && machine.hasDocker() === false,
        },
        domains: await Placement.domains(machine),
        freeAddress: DeployRequest.freeAddressBase(machine),
        machines: machines.map((other) => ({
            id: other.id,
            name: other.name,
            provider: other.provider ?? null,
            online: other.isOnline(),
            canDeployBuild: DaemonJobQueue.canDeployBuild(other),
        })),
    });
};

async function deployTemplate(req: Request, workspace: Workspace, machine: Machine, queue: DaemonJobQueue): Promise<JsonResponse> {
    const template = ServiceTemplateCatalog.make().find(String(req.input('template') ?? ''));
    if (template === null) {
        throw ValidationException.withMessages({ template: 'That template doesn’t exist.' });
    }

    const domain = req.input('domain');
    if (typeof domain === 'string') req.merge({ domain: DeployRequest.bareDomain(domain) });

    const rules = DeployRequest.templateRules(template);
    const data = await req.validate((template.isApp() ? { ...rules, commit: REF_RULES } : rules) as never, DeployRequest.templateMessages());

    DeployRequest.assertTemplateSupported(machine, template);
    const free = DeployRequest.freeDomain(machine, template, data);
    if (free !== null) data.domain = free;
    const webDomain = template.web ? ((data.domain ?? null) as string | null) : null;
    DeployRequest.assertWildcard(machine, webDomain, truthy(data.wildcard ?? false));
    DeployRequest.assertComposeFromRepo(machine, template);
    DeployRequest.assertBaseDir(machine, (data.base_dir ?? null) as string | null);
    await DeployRequest.assertDocker(machine, req.user<User>());
    await DeployRequest.assertDomainFree(machine, webDomain, String(data.service));
    const proxy = DeployRequest.proxy(machine, webDomain, (data.proxy ?? null) as string | null);
    const https = DeployRequest.https(machine, webDomain, data.https ?? null);
    let resolved: ResolvedRef | null = null;
    if (template.isApp()) {
        DeployRequest.assertRepo(String(data.repo), (data.commit ?? null) as string | null);
        resolved = await resolveCommit(String(data.repo), (data.commit ?? data.branch ?? null) as string | null, workspace);
        data.commit = resolved.commit;
    }

    const deployment = await TemplateDeployment.make(template, machine, data);
    await deployment.check();
    if (template.composeFromRepo() && deployment.port === null && filled(data.domain)) {
        throw ValidationException.withMessages({
            port: 'Your Compose file doesn’t publish a port, so there’s nothing for the domain to send visitors to. Publish the web one (like "127.0.0.1:8080:80"), or give the port here.',
        });
    }
    const job = DeployRequest.withBaseDir(DeployRequest.withHttps(DeployRequest.withProxy(deployment.job(), proxy), https), (data.base_dir ?? null) as string | null);
    const response = await dispatch(req, machine, queue, job);

    if (response.status !== 202) return response;

    const answer = response.data as Bag;
    await AppInstall.record(machine, req.user<User>(), template.slug, (answer.jobId ?? null) as string | null, 'panel');
    if (resolved !== null) {
        await AppDeploys.rememberBranch(machine, String(data.service), branchOf(data, resolved));
    }

    return json(
        {
            ...answer,
            ...DeployRequest.templateResult(deployment, data),
            commit: template.isApp() ? deployment.commit() : null,
            appUrl: template.isApp() || template.isImage() ? appUrl(workspace, machine, String(data.service)) : null,
        },
        202,
    );
}

/**
 * What to deploy can be a branch, a tag or a commit, and is the default branch's latest commit
 * when left out. Either way the job gets the exact commit it stands for now. It runs after the
 * cheap checks, so a refused deploy doesn't call GitHub.
 */
async function resolveCommit(repo: string, ref: string | null, workspace: Workspace): Promise<ResolvedRef> {
    if (GitRemote.isSsh(repo) && typeof ref === 'string' && pregMatch(DeployRequest.COMMIT_PATTERN, ref)) {
        return { commit: ref.toLowerCase(), ref: null };
    }
    try {
        return await RefResolver.make().resolve(repo, ref, workspace);
    } catch (e) {
        if (e instanceof ToolError) throw ValidationException.withMessages({ commit: e.message });
        throw e;
    }
}

/** The branch an app follows from now on: the one the dialog says, or the one it resolved. */
function branchOf(data: Bag, resolved: ResolvedRef): string | null {
    if (typeof data.branch === 'string' && data.branch !== '') return data.branch;

    return resolved.ref;
}

function appUrl(workspace: Workspace, machine: Machine, service: string): string {
    return workspace.url(`/machines/${machine.id}/services/app:${service}`);
}

async function dispatch(req: Request, machine: Machine, queue: DaemonJobQueue, job: Bag): Promise<JsonResponse> {
    let record;
    try {
        record = await queue.deploy(machine, req.user<User>() as User, job);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        return json({ error: e.message }, 503);
    }

    return json({ jobId: record.id, state: 'queued' }, 202);
}

function truthy(value: unknown): boolean {
    return !(value === false || value === null || value === undefined || value === 0 || value === '' || value === '0');
}
