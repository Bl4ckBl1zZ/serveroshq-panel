/**
 * App\Mcp\Tools\Deploy\Deploys (app/Mcp/Tools/Deploy/Deploys.php): what the deploy tools share.
 *
 * Instance methods (requireAvailable, deploy, retry) go through the DaemonJobQueue; the rest
 * are static, as in PHP.
 */
import { ValidationException } from '@/server/laravel/validation';
import { McpContext } from '@/server/mcp/McpContext';
import { Schema, type JsonSchema } from '@/server/mcp/Schema';
import { Scopes } from '@/server/models/McpToken';
import { ToolError } from '@/server/mcp/ToolError';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { DeploySource } from '@/server/models/DeploySource';
import type { Machine } from '@/server/models/Machine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { BuildSettings } from '@/server/support/Deploys/BuildSettings';
import { DeployFailure } from '@/server/support/Deploys/DeployFailure';
import { filled, isRuntimeException } from '@/server/support/Deploys/php';

type Bag = Record<string, unknown>;

export class Deploys {
    static readonly phpClass = 'App\\Mcp\\Tools\\Deploy\\Deploys';

    constructor(private readonly queue: DaemonJobQueue = DaemonJobQueue.make()) {}

    static make(): Deploys {
        return new Deploys();
    }

    async requireAvailable(machine: Machine): Promise<void> {
        const reason = await this.queue.unavailable(machine, 'deploy');
        if (reason !== null) throw new ToolError(reason);
    }

    async deploy(context: McpContext, machine: Machine, job: Bag, noCache = false): Promise<DaemonJob> {
        Deploys.refuseHostControl(context, job);

        try {
            return await context.within(() => this.queue.deploy(machine, context.user, job, { noCache }));
        } catch (e) {
            if (isRuntimeException(e)) throw new ToolError(e.message);
            throw e;
        }
    }

    /**
     * A repository's own Compose file can ask for anything (privileged, the Docker socket, the
     * host's disk), so new code or settings for an app built from one need the same "Run
     * commands" access as deploying it with deploy_template does. Repeating a deploy as it was
     * (retry) sends nothing new, so it isn't checked.
     */
    private static refuseHostControl(context: McpContext, job: Bag): void {
        const fromRepository = filled(job.compose_file ?? null) && filled(job.repo ?? null);
        if (!fromRepository || context.allows(Scopes.COMMANDS)) return;
        const app = String(job.service ?? 'This app');

        throw new ToolError(
            context.via === 'assistant'
                ? `${app} runs its repository’s own Compose file, which can control Docker on the machine (root access), and Ask AI never changes that. Tell the person to do it from the dashboard.`
                : `${app} runs its repository’s own Compose file, which can control Docker on the machine (root access), so changing it needs a connection allowed to run commands. Reconnect and allow “Run commands” (it needs two-factor authentication), or do it from the dashboard.`,
        );
    }

    async retry(context: McpContext, job: DaemonJob): Promise<DaemonJob> {
        try {
            return await context.within(() => this.queue.retry(job, context.user));
        } catch (e) {
            if (isRuntimeException(e)) throw new ToolError(e.message);
            throw e;
        }
    }

    static async appName(context: McpContext, machine: Machine, reference: unknown): Promise<string> {
        const ref = String(reference ?? '').trim();
        const name = ref.startsWith('app:') ? ref.slice(4) : ref;
        if (name === '') throw new ToolError('Say which app: the name it was deployed as (list_deploys shows them).');

        if (await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', name).exists()) return name;

        let service: Bag | null;
        try {
            service = (await context.service(machine, ref)) as Bag;
        } catch (e) {
            if (!(e instanceof ToolError)) throw e;
            service = null;
        }
        const details = (service?.details ?? {}) as Bag;
        const project = String(details.compose_project ?? '');
        const found = service?.app ?? (project.startsWith('serveros-') ? project.slice(9) : null);
        if (typeof found === 'string' && found !== '') return found;

        const known = (await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').whereNotNull('service').distinct().orderBy('service').limit(20).pluck('service')) as string[];

        throw new ToolError(
            service !== null
                ? `${String(service.display)} on ${machine.name} wasn’t deployed by ServerOS, so it has no deploys to work with.`
                : `Nothing called “${name}” was deployed on ${machine.name}.` + (known.length > 0 ? ' Deployed there: ' + known.join(', ') + '.' : ' list_deploys shows what was.'),
        );
    }

    static async lastCodeDeploy(machine: Machine, app: string): Promise<DaemonJob | null> {
        const { AppVersionController } = await import('@/server/http/controllers/AppVersionController');

        return AppVersionController.lastDeployOf(machine, app);
    }

    static async lastDeploy(machine: Machine, app: string): Promise<DaemonJob | null> {
        return (
            (await Deploys.lastCodeDeploy(machine, app)) ??
            (await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', app).where('state', 'succeeded').latest().first())
        );
    }

    /** Why a new app by this name can't be deployed: a deploy of it under way, or it's already there. */
    static async existing(machine: Machine, service: string): Promise<string | null> {
        const active = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', service).whereIn('state', ['queued', 'running']).latest().first();
        if (active !== null) return `A deploy of ${service} is already under way on ${machine.name} (job ${active.id}).`;

        const services = machine.inventory?.services;
        for (const found of Array.isArray(services) ? services : services !== null && typeof services === 'object' ? Object.values(services) : []) {
            if (found === null || typeof found !== 'object' || Array.isArray(found)) continue;
            const row = found as Record<string, unknown>;
            const release = AppReleases.parse(typeof row.name === 'string' ? row.name : null);
            const details = (row.details ?? {}) as Record<string, unknown>;
            if ((release?.app ?? null) === service || details.compose_project === `serveros-${service}`) return `${service} is already deployed on ${machine.name}.`;
        }

        return null;
    }

    /** Whether the app's code was uploaded as a .zip (nothing to fetch a new version from). */
    static fromUpload(repo: string | null): boolean {
        return String(repo ?? '').includes('/api/deploy-sources/');
    }

    static publicRepo(repo: string | null): string | null {
        return repo === null || repo.trim() === '' || Deploys.fromUpload(repo) ? null : repo;
    }

    static async present(job: DaemonJob, context: McpContext, liveIds: Record<string, string> = {}, logLines = 0): Promise<Bag> {
        const command = (job.command ?? null) as Bag | null;
        const spec = command !== null && typeof command.job === 'object' && command.job !== null && !Array.isArray(command.job) ? (command.job as Bag) : null;
        const repo = spec !== null ? (spec.repo ?? null) : null;
        const fromCode = filled(repo);
        const machine = job.relationLoaded('machine') ? (job.getRelation('machine') as Machine | null) : null;
        const error = (job.error ?? null) as Bag | null;
        const explanation = error === null ? null : await DeployFailure.explain(job);
        const kept = (v: unknown): boolean => v !== null && v !== undefined && v !== false && v !== '' && v !== 0 && v !== '0' && !(Array.isArray(v) && v.length === 0);

        const row: Bag = {
            id: job.id,
            machine: machine === null ? { id: job.machine_id } : { id: machine.id, name: machine.name },
            app: job.service,
            state: job.state,
            finished: McpContext.FINISHED.includes(job.state),
            phase: job.phase,
            progress: job.progress,
            kind: spec === null ? null : fromCode ? 'app' : 'stack',
            source: !fromCode ? null : Deploys.fromUpload(repo as string) ? 'upload' : 'git',
            repo: Deploys.publicRepo(repo as string | null),
            commit: fromCode ? (spec!.commit ?? null) : null,
            domains: spec !== null ? Object.values((spec.domains ?? []) as Bag) : [],
            port: spec !== null ? (spec.port ?? null) : null,
            live: (liveIds[String(job.service)] ?? null) === job.id,
            by: await job.startedByName(),
            error:
                error === null
                    ? null
                    : Object.fromEntries(
                          Object.entries({ phase: error.phase ?? null, message: error.message ?? null, nextStep: error.next_step ?? null, explanation }).filter(([, v]) => kept(v)),
                      ),
            retryable: job.isRetryable(),
            stale: job.isStale(),
            createdAt: job.created_at?.toIso8601String() ?? null,
            finishedAt: job.finished_at?.toIso8601String() ?? null,
            url: context.url(`/machines/${job.machine_id}?job=${job.id}`),
        };
        if (logLines > 0) {
            const log = Object.values((job.log ?? []) as unknown as Bag);
            row.log = log.slice(-logLines);
            row.logLines = log.length;
        }

        return row;
    }

    static async upload(repo: string | null): Promise<DeploySource | null> {
        if (!Deploys.fromUpload(repo)) return null;
        const { DeploySource: Sources } = await import('@/server/models/DeploySource');

        return Sources.fromRepoUrl(repo);
    }

    /** A validation failure as one line: each field's first message, a setting's with its name. */
    static explain(e: ValidationException): string {
        const lines: string[] = [];
        for (const [key, messages] of Object.entries(e.errors)) {
            const message = String(messages[0] ?? '');
            lines.push(key.startsWith('env.') ? `${key.slice(4)}: ${message}` : message);
        }

        return lines.join(' ');
    }

    static async check<T>(check: () => T | Promise<T>): Promise<T> {
        try {
            return await check();
        } catch (e) {
            if (e instanceof ValidationException) throw new ToolError(Deploys.explain(e));
            throw e;
        }
    }

    /** The `build` argument: how an app is built and run, as the app's build settings in the dashboard have it. */
    static buildSchema(description: string): JsonSchema {
        const text = (what: string, max: number = BuildSettings.MAX_COMMAND): JsonSchema => ({ type: ['string', 'null'], description: what, maxLength: max });

        return {
            ...Schema.object({
                method: Schema.string(
                    'How the image is made: railpack (Railpack works it out, no Dockerfile needed), dockerfile (the repository’s Dockerfile), compose (its Compose file) or image (a prebuilt image). Railpack and image need an up-to-date daemon.',
                    [...BuildSettings.METHODS],
                ),
                dockerfile: text('dockerfile: the Dockerfile’s path in the repository (default Dockerfile).', 200),
                target: text('dockerfile: the build stage to build (docker build --target).', 128),
                compose_file: text('compose: the Compose file’s path in the repository (default compose.yaml).', 200),
                image: text('image: the image to run, like ghcr.io/you/app:1.4. Private images use the workspace’s registry logins.', 300),
                install_command: text('railpack: replaces the install command it works out.'),
                build_command: text('railpack: replaces the build command it works out.'),
                start_command: text('railpack: replaces the start command it works out.'),
                base_dir: text('The app’s folder in its repository, for a monorepo, like apps/web.', 200),
                port: { type: ['integer', 'null'], minimum: 1, maximum: 65535, description: 'The port it listens on in its container. Null on an up-to-date daemon reads the image’s EXPOSE (or what a Compose file publishes).' },
                health: {
                    ...Schema.object({
                        enabled: Schema.boolean('Check the new version answers before switching to it (default on). Off only checks it keeps running.'),
                        path: Schema.string('The path to ask, like / or /health.', null, 200),
                        expected_status: Schema.integer('The HTTP status that counts as up; 0 for any answer below 500.', 0, 599),
                        timeout_secs: Schema.integer('Seconds each try may take.', 1, 120),
                        retries: Schema.integer('Failed tries allowed after the start period.', 1, 60),
                        start_period_secs: Schema.integer('Seconds it gets to boot before failed tries count.', 0, 900),
                        interval_secs: { type: ['integer', 'null'], minimum: 1, maximum: 300, description: 'Seconds between tries.' },
                    }),
                    description: 'The health check before a new version takes over.',
                },
                volumes: Schema.array(
                    Schema.object(
                        {
                            name: Schema.string('Lowercase letters, digits, dots, dashes and underscores, like data.', null, 63),
                            path: Schema.string('The folder in the container, like /data.', null, 500),
                        },
                        ['name', 'path'],
                    ),
                    'Named volumes kept between deploys.',
                    BuildSettings.MAX_VOLUMES,
                ),
                release_command: text('Run once in the new version before it serves (migrations, say). If it fails, the deploy fails and the live version keeps serving.'),
                post_deploy_command: text('Run in the new container once it’s live. A failure is only a warning.'),
                submodules: Schema.boolean('Fetch the repository’s submodules (default on).'),
                lfs: Schema.boolean('Fetch its Git LFS files (default on).'),
            }),
            description,
        };
    }

    static envFlagsSchema(): JsonSchema {
        return {
            type: 'object',
            description:
                'Where each setting goes, by name: "runtime" (only the running app), "build" (only the build: Dockerfile ARGs, Railpack’s build) or "both" (the default). Needs an up-to-date daemon for anything but both.',
            additionalProperties: { type: 'string', enum: ['build', 'runtime', 'both'] },
        };
    }

    static buildRules(): Record<string, unknown[]> {
        return { build: ['sometimes', 'nullable', 'array'], ...BuildSettings.rules('build.'), ...BuildSettings.flagRules() };
    }

    static waitSchema(): JsonSchema {
        return Schema.integer(
            'Seconds to wait before answering (0–25, default 0). Deploys usually take a few minutes, so this mostly catches early failures: follow the job with get_job or list_deploys.',
            0,
            McpContext.MAX_WAIT_SECONDS,
        );
    }

    static waitRules(): string[] {
        return ['sometimes', 'integer', 'min:0', 'max:' + McpContext.MAX_WAIT_SECONDS];
    }

    static reference(): (attribute: string, value: unknown, fail: (message: string) => unknown) => void {
        return (attribute, value, fail) => {
            if (!(typeof value === 'string' && value.trim() !== '') && !(typeof value === 'number' && Number.isInteger(value))) {
                fail(`The ${attribute} must be an id or a name.`);
            }
        };
    }

    static messages(): Record<string, string> {
        return {
            'service.required': 'Give the name to deploy it as, like my-app.',
            'service.regex': 'name must start with a letter and use only lowercase letters, digits and dashes, like my-app.',
            'service.max': 'name can be at most 63 characters.',
            'repo.required': 'Give the repository’s HTTPS address, like https://github.com/you/app.git.',
            'repo.url': 'repo must be a URL, like https://github.com/you/app.git.',
            'commit.required': 'Give the commit to deploy (ref).',
            'commit.regex': 'ref must be a branch, a tag or a full 40-character commit.',
            'port.required': 'Give the port the app listens on inside its container.',
            'port.between': 'port must be between 1 and 65535.',
            'port.integer': 'port must be a whole number.',
            'health_path.regex': 'health_path must be a path starting with /, like /health.',
            'domain.regex': 'Enter a domain like app.example.com.',
            'env.array': 'env must be an object of setting names to values.',
            'env.*.max': 'Each setting can be at most 64 KB.',
            'env.*.string': 'Each setting must be text (or true/false for the ones to accept).',
            'extra_env.max': 'extra_env can be at most 512 KB.',
        };
    }
}
