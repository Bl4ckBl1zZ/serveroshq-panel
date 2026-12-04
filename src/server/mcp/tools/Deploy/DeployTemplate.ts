/** App\Mcp\Tools\Deploy\DeployTemplate (deploy_template). */
import { AppInstall } from '@/server/models/AppInstall';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { BuildSettings } from '@/server/support/Deploys/BuildSettings';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { EnvFile } from '@/server/support/Deploys/EnvFile';
import { blank, filled } from '@/server/support/Deploys/php';
import type { ServiceTemplate } from '@/server/support/ServiceTemplates/ServiceTemplate';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { TemplateDeployment } from '@/server/support/ServiceTemplates/TemplateDeployment';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { Scopes } from '../../Scopes';
import { ToolError } from '../../ToolError';
import { DeployTool } from './DeployTool';
import { Deploys } from './Deploys';
import { DetectRepository } from './DetectRepository';
import { RefResolver } from './RefResolver';

type Bag = Record<string, unknown>;

const isRecord = (v: unknown): v is Bag => v !== null && typeof v === 'object' && !Array.isArray(v);
const truthy = (v: unknown): boolean => !(v === false || v === 0 || v === '0' || v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0));
const isScalar = (v: unknown): boolean => ['string', 'number', 'boolean'].includes(typeof v);
const empty = (v: unknown): boolean => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0) || (isRecord(v) && Object.keys(v).length === 0);

export class DeployTemplate extends DeployTool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\DeployTemplate';
    protected readonly toolName = 'deploy_template';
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
                template: ['required', 'string', 'max:100'],
                name: ['sometimes', 'nullable', 'string', 'max:63'],
                repo: ['sometimes', 'nullable', 'string', 'max:500'],
                ref: ['sometimes', 'nullable', 'string', 'max:255'],
                port: ['sometimes', 'nullable', 'integer', 'between:1,65535'],
                health_path: ['sometimes', 'nullable', 'string', 'max:200'],
                php: ['sometimes', 'nullable', 'string', 'max:10'],
                compose_file: ['sometimes', 'nullable', 'string', 'max:200'],
                base_dir: ['sometimes', 'nullable', 'string', 'max:200'],
                domain: ['sometimes', 'nullable', 'string', 'max:300'],
                wildcard: ['sometimes', 'boolean'],
                proxy: ['sometimes', 'nullable', 'string', 'in:caddy,nginx,apache,traefik'],
                https: ['sometimes', 'nullable', 'boolean'],
                env: ['sometimes', 'nullable', 'array'],
                extra_env: ['sometimes', 'nullable'],
                replace: ['sometimes', 'boolean'],
                image: ['sometimes', 'nullable', 'string', 'max:300'],
                free_address: ['sometimes', 'boolean'],
                ...Deploys.buildRules(),
                wait: Deploys.waitRules(),
            } as never,
            BuildSettings.messages('build.'),
        );

        const machine = await context.machine(given.machine);
        await this.deploys.requireAvailable(machine);

        const template = ServiceTemplateCatalog.make().find(String(given.template).trim());
        if (template === null) throw new ToolError(`No template “${String(given.template)}”. list_templates shows them.`);
        if (template.controlsHost() && !context.allows(Scopes.COMMANDS)) {
            throw new ToolError(
                context.via === 'assistant'
                    ? `${template.name} controls Docker on the machine, which is root access, and Ask AI never deploys that. Tell the person to deploy it from the dashboard.`
                    : `${template.name} controls Docker on the machine, which is root access, so deploying it needs a connection allowed to run commands. Reconnect and allow “Run commands” (it needs two-factor authentication), or deploy it from the dashboard.`,
            );
        }

        DeployTemplate.refuseWhatDoesNotApply(template, given);
        const env = DeployTemplate.env(template, given.env ?? []);
        const extra = DeployTemplate.extraEnv(given.extra_env ?? null);

        let repo: string | null = null;
        if (template.isApp()) {
            repo = String(given.repo ?? '').trim();
            if (repo === '') {
                throw new ToolError(`${template.name} builds your code: give repo, an HTTPS Git repository (public, or a private GitHub one the workspace has connected) like https://github.com/you/app.git.`);
            }
        }

        const build: Bag = isRecord(given.build) ? { ...given.build } : Array.isArray(given.build) ? { ...given.build } : {};
        if (filled(given.image ?? null)) build.image = String(given.image).trim();
        if (template.isImage() && blank(build.image ?? null)) throw new ToolError('docker-image runs a prebuilt image: give image, like ghcr.io/you/app:1.4.');
        await Deploys.check(() => DeployRequest.assertTemplateSupported(machine, template));

        const input: Bag = Object.fromEntries(
            Object.entries({
                service: filled(given.name ?? null) ? String(given.name).trim() : DeployTemplate.defaultName(template, repo ?? ((build.image as string | undefined) ?? null)),
                port: given.port ?? null,
                repo,
                health_path: given.health_path ?? null,
                php: given.php ?? null,
                compose_file: given.compose_file ?? null,
                base_dir: filled(given.base_dir ?? null) ? String(given.base_dir).replace(/^[ /\t]+|[ /\t]+$/g, '') : null,
                domain: DeployRequest.bareDomain(given.domain ?? null),
                wildcard: truthy(given.wildcard ?? false) ? true : null,
                https: given.https !== undefined && given.https !== null ? truthy(given.https) : null,
                env,
                extra_env: extra,
                build,
                env_flags: given.env_flags ?? null,
                free_address: given.free_address ?? null,
            }).filter(([, v]) => !empty(v)),
        );

        const rules = DeployRequest.templateRules(template) as Record<string, unknown>;
        const { commit: _commit, ...withoutCommit } = rules;
        await this.validate(input, withoutCommit as never, Deploys.messages());

        let resolved: { commit: string; ref: string | null } | null = null;
        if (template.isApp()) {
            await Deploys.check(() => DeployRequest.assertPublicRepo(String(repo)));
            resolved = (await RefResolver.make().resolve(String(repo), (given.ref as string | null | undefined) ?? null, context.workspace)) as { commit: string; ref: string | null };
            input.commit = resolved.commit;
        }

        const data = await this.validate(input, rules as never, { ...Deploys.messages(), ...DeployRequest.templateMessages() });
        const free = DeployRequest.freeDomain(machine, template, data);
        if (free !== null) data.domain = free;

        if (!truthy(given.replace ?? false)) {
            const existing = await Deploys.existing(machine, String(data.service));
            if (existing !== null) {
                throw new ToolError(
                    `${existing} Deploying ${template.name} as ${String(data.service)} would replace it. Choose another name, use deploy_new_version to ship new code for an app, or, if the person agrees to replace it, call again with replace: true.`,
                );
            }
        }

        const deployment = await Deploys.check(() => TemplateDeployment.make(template, machine, data));
        await Deploys.check(() => deployment.check());
        if (template.composeFromRepo() && deployment.port === null && filled(data.domain ?? null)) {
            throw new ToolError('The Compose file publishes no port, so the domain has nowhere to send visitors: give port, or publish one in the Compose file.');
        }
        const webDomain = template.web ? ((data.domain ?? null) as string | null) : null;
        await Deploys.check(() => DeployRequest.assertDomainFree(machine, webDomain, String(data.service)));
        await Deploys.check(() => DeployRequest.assertDocker(machine, context.user));
        await Deploys.check(() => DeployRequest.assertWildcard(machine, webDomain, truthy(data.wildcard ?? false)));
        await Deploys.check(() => DeployRequest.assertComposeFromRepo(machine, template));
        await Deploys.check(() => DeployRequest.assertBaseDir(machine, (data.base_dir ?? null) as string | null));

        const proxy = await Deploys.check(() => DeployRequest.proxy(machine, webDomain, (given.proxy ?? null) as string | null));
        const https = await Deploys.check(() => DeployRequest.https(machine, webDomain, given.https ?? null));
        let job = await this.deploys.deploy(
            context,
            machine,
            DeployRequest.withBaseDir(DeployRequest.withHttps(DeployRequest.withProxy(deployment.job(), typeof proxy === 'string' ? proxy : null), typeof https === 'boolean' ? https : null), (data.base_dir ?? null) as string | null),
        );
        await AppInstall.record(machine, context.user, template.slug, job.id, 'mcp');
        if (resolved !== null) await AppDeploys.rememberBranch(machine, String(data.service), resolved.ref);
        job = await context.waitForJob(job, Math.trunc(Number(given.wait ?? 0)));
        const result = DeployRequest.templateResult(deployment, data) as Bag;
        const generated = result.generated;

        return {
            jobId: job.id,
            state: job.state,
            machine: { id: machine.id, name: machine.name },
            name: data.service,
            ...result,
            templateKey: template.slug,
            repo,
            ref: resolved?.ref ?? null,
            commit: template.isApp() ? deployment.commit() : null,
            domain: template.web ? (data.domain ?? null) : null,
            wildcard: DeployRequest.isWildcard(Object.values((deployment.job().domains ?? []) as Bag)),
            generatedNote: empty(generated) ? null : 'These were generated for this deploy and are shown only now: give them to the person to keep somewhere safe.',
            keptNote: deployment.kept.length === 0 ? null : 'These settings were kept from the last deploy of ' + String(data.service) + ' rather than generated again, so its data and anything connected to it keep working.',
            job: await Present.job(job, 20),
            deploymentsUrl: context.url(`/machines/${machine.id}?job=${job.id}`),
            next: 'It builds and starts on the machine, then passes its health check before it goes live; that takes a few minutes. Follow it with get_job (id ' + job.id + ') or list_deploys.',
        };
    }

    private static refuseWhatDoesNotApply(template: ServiceTemplate, args: Bag): void {
        if (filled(args.php ?? null) && !TemplateDeployment.usesPhp(template)) throw new ToolError(`${template.name} doesn’t run on PHP: leave out php.`);
        if (filled(args.compose_file ?? null) && !template.composeFromRepo()) {
            throw new ToolError(`${template.name} doesn’t run a Compose file from the repository: leave out compose_file, or use compose-file.`);
        }
        if (!template.isApp()) {
            for (const key of template.isImage() ? ['repo', 'ref'] : ['repo', 'ref', 'health_path', 'image']) {
                if (filled(args[key] ?? null)) {
                    throw new ToolError(
                        template.isImage() ? `${template.name} runs a prebuilt image, not built from code: leave out ${key}.` : `${template.name} is a ready-made stack, not built from code: leave out ${key}.`,
                    );
                }
            }
        }
        if (template.isApp() && filled(args.image ?? null)) throw new ToolError(`${template.name} builds a repository: leave out image, or use docker-image.`);
        if (!template.portEditable && args.port !== undefined && args.port !== null && Math.trunc(Number(args.port)) !== template.port) {
            throw new ToolError(`${template.name} always listens on port ${String(template.port)}: leave out port.`);
        }
        if (!template.web && filled(args.domain ?? null)) throw new ToolError(`${template.name} isn’t a web service, so it can’t have a domain: leave out domain.`);
    }

    private static env(template: ServiceTemplate, given: unknown): Record<string, string> {
        const keys = template.env.map((field) => String((field as unknown as Bag).key));
        const env: Record<string, string> = {};
        const entries = Array.isArray(given) ? given.map((v, i) => [i, v] as const) : isRecord(given) ? Object.entries(given) : [];
        for (const [key, value] of entries) {
            if (typeof key !== 'string' || !keys.includes(key)) {
                throw new ToolError(`${template.name} has no setting “${String(key)}”` + (keys.length === 0 ? '' : ' (it has ' + keys.join(', ') + ')') + '. Put other environment variables in extra_env.');
            }
            if (value !== null && !isScalar(value)) throw new ToolError(`env.${key} must be text, a number, or true/false.`);
            env[key] = value === true ? 'true' : value === false || value === null ? '' : String(value);
        }

        return env;
    }

    private static extraEnv(extra: unknown): string | null {
        if (extra === null || extra === '' || (Array.isArray(extra) && extra.length === 0)) return null;
        if (typeof extra === 'string') return extra;
        if (!isRecord(extra) && !Array.isArray(extra)) throw new ToolError('extra_env must be KEY=value lines, or an object of names to values.');

        const lines: string[] = [];
        const entries = Array.isArray(extra) ? extra.map((v, i) => [i, v] as const) : Object.entries(extra);
        for (const [key, raw] of entries) {
            if (typeof key !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
                throw new ToolError('extra_env names must be letters, digits and underscores, not starting with a digit (like API_URL).');
            }
            if (raw !== null && !isScalar(raw)) throw new ToolError(`extra_env.${key} must be text or a number.`);
            const value = typeof raw === 'boolean' ? (raw ? 'true' : 'false') : raw === null ? '' : String(raw);
            lines.push(EnvFile.line(key, value));
        }

        return lines.join('\n');
    }

    static defaultName(template: ServiceTemplate, repo: string | null): string {
        const base = template.slug === 'custom-dockerfile' || template.composeFromRepo() || template.railpack() || template.isImage() ? 'app' : template.slug;
        const fromTemplate = base.replace(/[^a-z0-9-]/g, '-').slice(0, 63);
        // An image is named after its repository, without the tag or digest.
        if (template.isImage() && repo !== null) repo = repo.replace(/(@sha256:[a-f0-9]+|:[^/:]+)$/, '');

        return repo !== null && repo !== '' ? DetectRepository.serviceName(repo) || fromTemplate : fromTemplate;
    }
}
