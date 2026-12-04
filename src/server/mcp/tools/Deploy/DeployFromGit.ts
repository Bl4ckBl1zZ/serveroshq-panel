/** App\Mcp\Tools\Deploy\DeployFromGit (deploy_from_git). */
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { BuildSettings } from '@/server/support/Deploys/BuildSettings';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { filled } from '@/server/support/Deploys/php';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { Scopes } from '../../Scopes';
import { ToolError } from '../../ToolError';
import { DeployTool } from './DeployTool';
import { Deploys } from './Deploys';
import { DetectRepository } from './DetectRepository';
import { RefResolver } from './RefResolver';

type Bag = Record<string, unknown>;

const truthy = (v: unknown): boolean => !(v === false || v === 0 || v === '0' || v === null || v === undefined || v === '');

export class DeployFromGit extends DeployTool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\DeployFromGit';
    protected readonly toolName = 'deploy_from_git';
    private readonly deploys = Deploys.make();

    override scope(): string {
        return Scopes.WRITE;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const given = await this.validate(
            args,
            {
                machine: ['required', Deploys.reference()],
                repo: ['required', 'string', 'max:500'],
                ref: ['sometimes', 'nullable', 'string', 'max:255'],
                name: ['sometimes', 'nullable', 'string', 'max:63'],
                port: ['required'],
                health_path: ['sometimes', 'nullable', 'string', 'max:200'],
                domain: ['sometimes', 'nullable', 'string', 'max:300'],
                wildcard: ['sometimes', 'boolean'],
                proxy: ['sometimes', 'nullable', 'string', 'in:caddy,nginx,apache,traefik'],
                https: ['sometimes', 'nullable', 'boolean'],
                replace: ['sometimes', 'boolean'],
                ...Deploys.buildRules(),
                wait: Deploys.waitRules(),
            } as never,
            BuildSettings.messages('build.'),
        );

        const machine = await context.machine(given.machine);
        await this.deploys.requireAvailable(machine);

        const repo = String(given.repo).trim();
        const input: Bag = Object.fromEntries(
            Object.entries({
                service: filled(given.name ?? null) ? String(given.name).trim() : DetectRepository.serviceName(repo) || 'app',
                repo,
                port: given.port,
                health_path: filled(given.health_path ?? null) ? given.health_path : '/',
                domain: DeployRequest.bareDomain(given.domain ?? null),
                wildcard: truthy(given.wildcard ?? false) ? true : null,
            }).filter(([, v]) => v !== null && v !== undefined && v !== ''),
        );

        const rules = DeployRequest.gitRules();
        const { commit: _commit, ...withoutCommit } = rules;
        await this.validate(input, withoutCommit as never, Deploys.messages());
        await Deploys.check(() => DeployRequest.assertPublicRepo(repo));

        const resolved = (await RefResolver.make().resolve(repo, (given.ref as string | null | undefined) ?? null, context.workspace)) as { commit: string; ref: string | null };
        const data = await this.validate({ ...input, commit: resolved.commit }, rules as never, Deploys.messages());

        if (!truthy(given.replace ?? false)) {
            const existing = await Deploys.existing(machine, String(data.service));
            if (existing !== null) {
                throw new ToolError(
                    `${existing} Deploying this as ${String(data.service)} would replace it. Choose another name, use deploy_new_version to ship new code for that app, or, if the person agrees to replace it, call again with replace: true.`,
                );
            }
        }

        const domain = (data.domain ?? null) as string | null;
        await Deploys.check(() => DeployRequest.assertDocker(machine, context.user));
        await Deploys.check(() => DeployRequest.assertWildcard(machine, domain, truthy(data.wildcard ?? false)));
        await Deploys.check(() => DeployRequest.assertDomainFree(machine, domain, String(data.service)));

        const proxy = await Deploys.check(() => DeployRequest.proxy(machine, domain, (given.proxy ?? null) as string | null));
        const https = await Deploys.check(() => DeployRequest.https(machine, domain, given.https ?? null));
        let spec = DeployRequest.withHttps(DeployRequest.withProxy(DeployRequest.gitJob(data), typeof proxy === 'string' ? proxy : null), typeof https === 'boolean' ? https : null);
        spec = await Deploys.check(() => DeployRequest.gitBuild(machine, spec, { build: given.build ?? [], env_flags: given.env_flags ?? [] }));
        let job = await this.deploys.deploy(context, machine, spec);
        await AppDeploys.rememberBranch(machine, String(spec.service), resolved.ref);
        job = await context.waitForJob(job, Math.trunc(Number(given.wait ?? 0)));
        const domains = Object.values((spec.domains ?? []) as Bag);
        const health = (spec.health ?? {}) as Bag;

        return {
            jobId: job.id,
            state: job.state,
            machine: { id: machine.id, name: machine.name },
            name: spec.service,
            repo: spec.repo,
            ref: resolved.ref,
            commit: spec.commit,
            port: spec.port,
            healthPath: health.path ?? null,
            domain: domains[0] ?? null,
            wildcard: DeployRequest.isWildcard(domains),
            url: domains[0] !== undefined ? ((spec.https ?? true) ? 'https://' : 'http://') + String(domains[0]) : typeof spec.port === 'number' && Number.isInteger(spec.port) ? machine.localAddress(spec.port) : null,
            job: await Present.job(job, 20),
            deploymentsUrl: context.url(`/machines/${machine.id}?job=${job.id}`),
            next: 'It builds on the machine and passes its health check before it goes live; that takes a few minutes. Follow it with get_job (id ' + job.id + ') or list_deploys.',
        };
    }
}
