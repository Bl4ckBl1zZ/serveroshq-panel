/**
 * App\Support\ServiceTemplates\TemplateDeployment (app/Support/ServiceTemplates/TemplateDeployment.php):
 * one template deployed on a machine: its settings (given, generated or kept from the last
 * deploy), its address and port, and the deploy spec it becomes.
 *
 * PHP resolves the settings in the constructor; here `await TemplateDeployment.make(...)` does
 * (it reads the app's last deploy).
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { ValidationException } from '@/server/laravel/validation';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { DaemonFacts } from '@/server/support/DaemonFacts';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { BuildSettings, type Health } from '@/server/support/Deploys/BuildSettings';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { EnvFile } from '@/server/support/Deploys/EnvFile';
import { SettingNames } from '@/server/support/Deploys/SettingNames';
import { filled, isRecord, phpJsonEncode } from '@/server/support/Deploys/php';
import { Placement } from '@/server/support/Projects/Placement';
import { RepositoryDetector } from './RepositoryDetector';
import type { ServiceTemplate } from './ServiceTemplate';

type Bag = Record<string, unknown>;

const PUBLIC_ENV = /^(NEXT_PUBLIC_|VITE_|NUXT_PUBLIC_|PUBLIC_|REACT_APP_|EXPO_PUBLIC_)/;

export class TemplateDeployment {
    static readonly phpClass = 'App\\Support\\ServiceTemplates\\TemplateDeployment';

    env: Record<string, string> = {};

    generated: { key: string; label: string; value: string }[] = [];

    // Reused on redeploy: a database takes its password only once, and a new APP_KEY breaks encrypted data.
    kept: string[] = [];

    private previousEnvCache: Record<string, string> | null = null;

    url: string;

    // Null on a newer daemon for an app it reads the port of itself.
    port: number | null;

    // Whether the machine's daemon reads build settings, so the spec gets them.
    readonly isNew: boolean;

    private settingsCache: BuildSettings | null = null;

    private constructor(
        readonly template: ServiceTemplate,
        readonly machine: Machine,
        private readonly input: Bag,
    ) {
        this.isNew = DaemonJobQueue.canDeployBuild(machine) && (template.isApp() || template.isImage());
        const build = isRecord(input.build) ? input.build : {};
        let given: number | null = input.port !== undefined && input.port !== null ? Math.trunc(Number(input.port)) || 0 : null;
        if (Object.prototype.hasOwnProperty.call(build, 'port')) {
            given = build.port === null || build.port === '' ? null : Math.trunc(Number(build.port)) || 0;
        }
        this.port =
            template.portEditable && given !== null ? given : this.isNew && template.portEditable && TemplateDeployment.readsPort(template) ? null : template.port;

        const domain = this.domain();
        const https = input.https ?? true;
        this.url =
            domain !== null
                ? `${https === false || https === 0 || https === '0' || https === '' ? 'http://' : 'https://'}${domain}`
                : this.port !== null
                  ? (machine.localAddress(this.port) ?? `http://${machine.ip_address || 'localhost'}:${this.port}`)
                  : `http://${machine.ip_address || 'localhost'}`;
    }

    static async make(template: ServiceTemplate, machine: Machine, input: Bag): Promise<TemplateDeployment> {
        const deployment = new TemplateDeployment(template, machine, input);
        await deployment.resolveEnv();

        return deployment;
    }

    /** Templates whose port the daemon can read itself, so leaving it empty works. */
    static readsPort(template: ServiceTemplate): boolean {
        return template.isImage() || template.composeFromRepo() || (template.isApp() && template.dockerfile === 'Dockerfile');
    }

    job(): Bag {
        const template = this.template;

        const spec: Bag = {
            type: 'deploy',
            service: this.input.service,
            repo: template.isApp() ? this.input.repo : '',
            commit: this.commit(),
            files: { ...this.files(), ...this.buildEnvFile() },
            compose_file: this.composeFile(),
            dockerfile: template.isApp() && !template.composeFromRepo() ? template.dockerfile : null,
            env: { ...this.env },
            health: this.health(),
            domains: DeployRequest.domains(this.domain(), truthy(this.input.wildcard ?? false)),
            port: this.port ?? template.port,
        };
        const build = isRecord(this.input.build) ? this.input.build : {};
        if (!this.isNew && (Object.keys(build).length === 0 || !(template.isApp() || template.isImage()))) {
            return spec;
        }
        // An older daemon gets only what it reads (port, health, the Dockerfile).
        const settings = this.isNew ? this.settings() : BuildSettings.fromSpec({ ...spec, env: this.env }).with(build);

        return settings.applyValues(settings.apply({ ...spec, files: this.files(), env: this.env }, this.isNew), this.env, this.isNew);
    }

    /**
     * How it's built and run, on a daemon that reads build settings: the template's defaults,
     * with what the request's `build` and `env_flags` change.
     */
    settings(): BuildSettings {
        if (this.settingsCache !== null) return this.settingsCache;
        const template = this.template;
        const method = template.isImage()
            ? BuildSettings.IMAGE
            : template.railpack()
              ? BuildSettings.RAILPACK
              : template.composeFromRepo()
                ? BuildSettings.COMPOSE
                : template.dockerfile !== null && template.dockerfile !== 'Dockerfile'
                  ? BuildSettings.TEMPLATE
                  : BuildSettings.DOCKERFILE;
        const path = filled(this.input.health_path) ? String(this.input.health_path) : (template.health ?? '/');
        const known = method === BuildSettings.TEMPLATE && path !== '/';
        const health: Health =
            !template.web || template.health === null
                ? { ...BuildSettings.CUSTOM_HEALTH, enabled: false }
                : known
                  ? { enabled: true, path, expected_status: 200, timeout_secs: 30, retries: template.healthRetries ?? 5, start_period_secs: 60, interval_secs: null }
                  : { ...BuildSettings.CUSTOM_HEALTH, path, retries: Math.max(BuildSettings.CUSTOM_HEALTH.retries, template.healthRetries ?? 0) };
        const build = isRecord(this.input.build) ? { ...this.input.build } : {};
        delete build.port;

        const settings = new BuildSettings({
            method,
            dockerfile: [BuildSettings.DOCKERFILE, BuildSettings.TEMPLATE].includes(method) ? (template.dockerfile ?? 'Dockerfile') : null,
            composeFile: method === BuildSettings.COMPOSE ? this.composeFile() : null,
            baseDir: filled(this.input.base_dir) ? String(this.input.base_dir) : null,
            port: this.port,
            health,
            network: BuildSettings.NETWORK,
        }).with(build);
        settings.port = this.port;

        const flags = this.input.env_flags ?? null;
        return (this.settingsCache = settings.withFlags(flags === null ? {} : (flags as Bag), Object.keys(this.env)));
    }

    /**
     * Turns down build settings this machine's daemon can't do, or that don't fit together, keyed under build.
     *
     * @throws ValidationException
     */
    async check(): Promise<void> {
        if (this.isNew) {
            await this.settings().check(this.machine, 'build.', !this.template.isImage());
            return;
        }
        const build = isRecord(this.input.build) ? this.input.build : {};
        const flags = (this.input.env_flags ?? null) === null ? {} : (this.input.env_flags as Bag);
        if (Object.keys(build).length === 0 && Object.keys(flags).length === 0) return;
        const spec = this.job();
        await BuildSettings.fromSpec(spec).with(build).withFlags(flags, Object.keys(this.env)).check(this.machine, 'build.', !this.template.isImage());
    }

    composeFile(): string | null {
        if (this.template.isImage()) return null;
        if (!this.template.isApp()) return 'compose.yaml';
        if (!this.template.composeFromRepo()) return null;
        const given = this.input.compose_file ?? null;

        return typeof given === 'string' && given !== '' ? given : this.template.compose;
    }

    private files(): Record<string, string> {
        let files = { ...this.template.files };
        const php = this.input.php ?? null;
        if (typeof php === 'string' && RepositoryDetector.PHP_VERSIONS.includes(php)) {
            files = Object.fromEntries(Object.entries(files).map(([name, file]) => [name, file.replace(/serversideup\/php:\d+\.\d+-/g, `serversideup/php:${php}-`)]));
        }
        const tag = this.tag();
        if (tag !== null && files['compose.yaml'] !== undefined) {
            files['compose.yaml'] = TemplateDeployment.retag(this.template, files['compose.yaml'], tag);
        }

        return this.withoutStalwartPublicUrl(files);
    }

    /** A tag as Docker takes one. */
    static readonly TAG = /^\w[\w.-]{0,127}\n?$/;

    /** A Compose file's image line: what it says before the tag, and the tag. */
    private static readonly IMAGE_LINE = /^(\s*image:\s*[^\s:"']+):([^\s"']+)\s*$/m;

    /**
     * Another tag of a Compose template's own image, asked for by `tag` (postgres:16 where the
     * template runs postgres:17): for a database made to match one whose data comes in.
     */
    private tag(): string | null {
        const tag = this.input.tag ?? null;

        return !this.template.isApp() && !this.template.isImage() && typeof tag === 'string' && TemplateDeployment.TAG.test(tag) ? tag : null;
    }

    /**
     * The file with its first image on `tag`. PostgreSQL 18 and later keep their data under
     * /var/lib/postgresql, so that's what its volume holds there: on the old path the data would
     * stay in the container.
     */
    private static retag(template: ServiceTemplate, file: string, tag: string): string {
        file = file.replace(TemplateDeployment.IMAGE_LINE, (_match, before: string) => `${before}:${tag}`);
        const m = /^\d+/.exec(tag);
        const major = m !== null ? parseInt(m[0], 10) : null;
        if (template.slug === 'postgres' && (major === null || major >= 18)) {
            file = file.replaceAll(':/var/lib/postgresql/data', ':/var/lib/postgresql');
        }

        return file;
    }

    /**
     * The tag a deploy of a Compose template ran its image on, when it isn't the template's own,
     * so a copy of a database made from it keeps its version.
     */
    static tagOf(template: ServiceTemplate, job: Bag | null): string | null {
        const files = job?.files ?? null;
        const deployed = isRecord(files) && typeof files['compose.yaml'] === 'string' ? files['compose.yaml'] : null;
        const ran = deployed === null ? null : TemplateDeployment.IMAGE_LINE.exec(deployed);
        const own = TemplateDeployment.IMAGE_LINE.exec(template.files['compose.yaml'] ?? '');
        if (ran === null || own === null) return null;

        return ran[1] === own[1] && ran[2] !== own[2] && TemplateDeployment.TAG.test(ran[2]) ? ran[2] : null;
    }

    private withoutStalwartPublicUrl(files: Record<string, string>): Record<string, string> {
        if (this.template.slug !== 'stalwart' || this.env.STALWART_PUBLIC_URL !== undefined || files['compose.yaml'] === undefined) return files;

        return { ...files, 'compose.yaml': files['compose.yaml'].replaceAll('    environment:\n      STALWART_PUBLIC_URL: ${STALWART_PUBLIC_URL}\n', '') };
    }

    static usesPhp(template: ServiceTemplate): boolean {
        return Object.values(template.files).some((file) => file.includes('serversideup/php:'));
    }

    private buildEnvFile(): Record<string, string> {
        if (!this.template.isApp() || this.template.composeFromRepo()) return {};

        const lines: string[] = [];
        for (const [key, value] of Object.entries(this.env)) {
            if (PUBLIC_ENV.test(key)) {
                const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '');
                lines.push(`${key}="${escaped}"`);
            }
        }

        return lines.length === 0 ? {} : { '.env.production.local': `${lines.join('\n')}\n` };
    }

    commit(): string {
        if (this.template.isApp()) return String(this.input.commit ?? '').toLowerCase();
        if (this.template.isImage()) return BuildSettings.imageCommit(this.image());
        // json_encode of PHP's array: [] for no files, an object otherwise.
        const files = Object.keys(this.template.files).length === 0 ? [] : this.template.files;
        // Another tag is another commit. Without one it's what it always was, so an earlier deploy doesn't look changed.
        const tag = this.tag();

        return createHash('sha1')
            .update(`${this.template.slug}\n${phpJsonEncode(files)}${tag === null ? '' : `\n${tag}`}`)
            .digest('hex');
    }

    image(): string {
        const build = isRecord(this.input.build) ? this.input.build : {};

        return String(build.image ?? this.input.image ?? '').trim();
    }

    private domain(): string | null {
        const domain = this.input.domain ?? null;

        return this.template.web && filled(domain) ? String(domain).toLowerCase() : null;
    }

    private health(): Bag | null {
        if (!this.template.web) return null;

        const path = this.template.isApp() && filled(this.input.health_path) ? String(this.input.health_path) : this.template.health;

        return path === null
            ? null
            : { path, expected_status: 200, timeout_secs: 30, retries: this.template.healthRetries ?? (this.template.isApp() ? 5 : 8) };
    }

    private async previousEnv(): Promise<Record<string, string>> {
        if (this.previousEnvCache !== null) return this.previousEnvCache;
        const service = this.input.service ?? null;
        const last =
            typeof service !== 'string' || service === '' || Placement.containers(this.machine, service).length === 0
                ? null
                : await DaemonJob.query()
                      .where('machine_id', this.machine.id)
                      .where('kind', 'deploy')
                      .where('service', service)
                      .whereNotIn('state', ['refused', 'cancelled'])
                      .latest()
                      .first();
        const command = isRecord(last?.command) ? last.command : {};
        const job = isRecord(command.job) ? command.job : {};

        return (this.previousEnvCache = BuildSettings.map(job.env));
    }

    private async resolveEnv(): Promise<void> {
        const given = isRecord(this.input.env) ? this.input.env : {};
        const errors: Record<string, string> = {};

        for (const field of this.template.env) {
            const key = field.key;
            let value = given[key] !== undefined && given[key] !== null ? String(given[key]).trim() : '';

            if (field.accept ?? false) {
                if (!['1', 'true', 'on', 'yes'].includes(value.toLowerCase())) {
                    errors[`env.${key}`] = `You need to accept this to deploy ${this.template.name}.`;
                }
                this.env[key] = 'TRUE';
                continue;
            }

            if (value === '') {
                const fallback = field.default ?? '';
                value = this.generate(fallback);

                const previous = await this.previousEnv();
                if (value !== fallback && previous[key] !== undefined && previous[key] !== '') {
                    value = previous[key];
                    this.kept.push(key);
                } else if (value !== fallback && (field.secret ?? false)) {
                    this.generated.push({ key, label: field.label, value });
                }
            }

            if (value === '' && (field.required ?? false)) {
                errors[`env.${key}`] = `${field.label} is required.`;
            }

            this.env[key] = value;
        }

        for (const [key, value] of Object.entries(this.parseExtraEnv(errors))) {
            this.env[key] = value;
        }

        if (this.port !== null) {
            this.env.PORT = String(this.port);
        } else {
            delete this.env.PORT;
        }
        this.env.DOCKER_BRIDGE = DaemonFacts.dockerBridge(this.machine.facts ?? {});
        this.applyStalwartPublicUrl();

        if (Object.keys(errors).length > 0) throw ValidationException.withMessages(errors);
    }

    /**
     * Stalwart publishes its sign-in URLs from this variable. A domain always becomes an https URL
     * unless one was typed; with no domain the variable is left unset.
     */
    private applyStalwartPublicUrl(): void {
        if (this.template.slug !== 'stalwart') return;

        const env = isRecord(this.input.env) ? this.input.env : {};
        const typed = String(env.STALWART_PUBLIC_URL ?? '').trim();
        if (typed !== '') {
            this.env.STALWART_PUBLIC_URL = typed;
            return;
        }

        const domain = this.domain();
        if (domain !== null) {
            this.env.STALWART_PUBLIC_URL = `https://${domain}`;
            return;
        }

        delete this.env.STALWART_PUBLIC_URL;
    }

    private generate(fallback: string): string {
        let m = /^\{(random|base64):([1-9]\d*)\}$/.exec(fallback);
        if (m !== null) {
            const length = Math.max(1, Math.min(256, parseInt(m[2], 10)));

            return m[1] === 'random' ? Str.random(length) : `base64:${randomBytes(length).toString('base64')}`;
        }
        if (fallback === '{url}') return this.url;
        // {host}: the same address without the scheme, for apps that want a host name.
        if (fallback === '{host}') return this.url.replace(/^https?:\/\//, '');
        // {jwt:role:KEY}: a long-lived HS256 token for role, signed with the value of the earlier field KEY.
        m = /^\{jwt:([a-z_]+):([A-Z0-9_]+)\}$/.exec(fallback);
        if (m !== null && (this.env[m[2]] ?? '') !== '') {
            const encode = (part: Bag): string => Buffer.from(phpJsonEncode(part)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
            const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ role: m[1], iss: 'supabase', iat: now().getTimestamp(), exp: now().addYears(10).getTimestamp() })}`;
            const signature = createHmac('sha256', this.env[m[2]]).update(unsigned).digest('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

            return `${unsigned}.${signature}`;
        }

        return fallback;
    }

    /** Settings pasted as a .env file: export, quotes, values over several lines and comments all read as dotenv tools read them. */
    private parseExtraEnv(errors: Record<string, string>): Record<string, string> {
        const parsed = EnvFile.parse(String(this.input.extra_env ?? ''));
        const first = Object.values(parsed.errors)[0];
        const refused = first === undefined ? SettingNames.firstRefused(Object.keys(parsed.variables)) : null;
        if (first !== undefined) errors.extra_env = first;
        else if (refused !== null) errors.extra_env = SettingNames.reason(refused);

        return parsed.variables;
    }
}

function truthy(value: unknown): boolean {
    return !(value === false || value === null || value === undefined || value === 0 || value === '' || value === '0');
}
