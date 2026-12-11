/**
 * App\Support\Deploys\BuildSettings (app/Support/Deploys/BuildSettings.php): how an app is built
 * and run: everything in its deploy spec apart from the code (repository and commit), its domains
 * and its settings' values. The same rules check a new deploy and an edit on the app's page, and
 * apply() writes the result into the spec the daemon gets. Daemons from
 * `daemon.deploy_build_since` read the new fields; older ones are never sent them.
 *
 * Settings each have two switches: runtime (in `env`) and build (in `build.args`).
 *
 * A spec is a plain object; PHP's associative arrays keep their key order here, and maps
 * (`env`, `files`) are plain objects (callers cast them as PHP does before sending).
 */
import { createHash } from 'node:crypto';
import type { Machine } from '@/server/models/Machine';
import { strval } from '@/server/laravel/php';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { blank, pregMatch } from './php';
import { DeployRequestPatterns } from './patterns';
import { EnvFile } from './EnvFile';

type Bag = Record<string, unknown>;

export interface Health {
    enabled: boolean;
    path: string;
    expected_status: number;
    timeout_secs: number;
    retries: number;
    start_period_secs: number;
    interval_secs: number | null;
}

export interface Flags {
    build: boolean;
    runtime: boolean;
}

export interface Volume {
    name: string;
    path: string;
    read_only?: boolean;
}

/** PHP's `! empty($value)`. */
const filled = (value: unknown): boolean =>
    !(value === undefined || value === null || value === false || value === 0 || value === '' || value === '0' || (Array.isArray(value) && value.length === 0));

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);

/** PHP (int) of a decoded value. */
const int = (value: unknown): number => {
    if (typeof value === 'number') return Math.trunc(value);
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value === 'string') {
        const m = /^\s*[+-]?\d+/.exec(value);
        return m === null ? 0 : parseInt(m[0], 10);
    }
    return 0;
};

/** PHP (bool) of a decoded value. */
const bool = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.length > 0;
    if (isRecord(value)) return true;
    return !(value === false || value === null || value === undefined || value === 0 || value === '' || value === '0');
};

/** ksort() for string keys (strcmp order). */
export function ksort<T>(map: Record<string, T>): Record<string, T> {
    return Object.fromEntries(Object.entries(map).sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b))));
}

// Setting names are chosen by people, and names like `constructor` or `__proto__` are valid,
// so maps keyed by them are read and written as own keys only (as a PHP array would be).
const ownKey = <T>(map: Record<string, T>, key: string): T | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);
const put = <T>(map: Record<string, T>, key: string, value: T): void => {
    Object.defineProperty(map, key, { value, writable: true, enumerable: true, configurable: true });
};

export class BuildSettings {
    static readonly phpClass = 'App\\Support\\Deploys\\BuildSettings';

    static readonly RAILPACK = 'railpack';

    static readonly DOCKERFILE = 'dockerfile';

    static readonly COMPOSE = 'compose';

    static readonly IMAGE = 'image';

    // ServerOS's own Dockerfile for a framework (a template's files).
    static readonly TEMPLATE = 'template';

    /** What a person can choose. A template's own Dockerfile is only ever kept. */
    static readonly METHODS = [BuildSettings.RAILPACK, BuildSettings.DOCKERFILE, BuildSettings.COMPOSE, BuildSettings.IMAGE] as const;

    static readonly NETWORK = 'serveros';

    static readonly PUBLIC_ENV = /^(NEXT_PUBLIC_|VITE_|NUXT_PUBLIC_|PUBLIC_|REACT_APP_|EXPO_PUBLIC_)/;

    static readonly BUILD_ENV_FILE = '.env.production.local';

    static readonly VOLUME_NAME_PATTERN = '/^[a-z0-9][a-z0-9_.-]{0,62}$/';

    // An absolute path in the container, never the root itself.
    static readonly VOLUME_PATH_PATTERN = '#^(?!.*/\\.\\.?(?:/|$))/[A-Za-z0-9._@+-]+(?:/[A-Za-z0-9._@+-]+)*/?$#';

    // A file inside the repository: no leading slash, no part starting with a dot.
    static readonly FILE_PATTERN = '#^[A-Za-z0-9_][A-Za-z0-9._-]*(?:/[A-Za-z0-9_][A-Za-z0-9._-]*)*$#';

    static readonly TARGET_PATTERN = '/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/';

    // registry/name:tag or name@sha256:..., as `docker pull` takes it.
    static readonly IMAGE_PATTERN =
        '#^[a-z0-9]+(?:[._-][a-z0-9]+)*(?::\\d{1,5})?(?:/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$#';

    static readonly MAX_COMMAND = 4000;

    static readonly MAX_VOLUMES = 20;

    static readonly CUSTOM_HEALTH: Readonly<Health> = { enabled: true, path: '/', expected_status: 0, timeout_secs: 10, retries: 5, start_period_secs: 60, interval_secs: 3 };

    method: string;
    dockerfile: string | null;
    target: string | null;
    composeFile: string | null;
    image: string | null;
    installCommand: string | null;
    buildCommand: string | null;
    startCommand: string | null;
    baseDir: string | null;
    port: number | null;
    health: Health;
    volumes: Volume[];
    releaseCommand: string | null;
    postDeployCommand: string | null;
    submodules: boolean;
    lfs: boolean;
    network: string | null;
    flags: Record<string, Flags>;

    constructor(init: {
        method: string;
        dockerfile?: string | null;
        target?: string | null;
        composeFile?: string | null;
        image?: string | null;
        installCommand?: string | null;
        buildCommand?: string | null;
        startCommand?: string | null;
        baseDir?: string | null;
        port?: number | null;
        health?: Health;
        volumes?: Volume[];
        releaseCommand?: string | null;
        postDeployCommand?: string | null;
        submodules?: boolean;
        lfs?: boolean;
        network?: string | null;
        flags?: Record<string, Flags>;
    }) {
        this.method = init.method;
        this.dockerfile = init.dockerfile ?? null;
        this.target = init.target ?? null;
        this.composeFile = init.composeFile ?? null;
        this.image = init.image ?? null;
        this.installCommand = init.installCommand ?? null;
        this.buildCommand = init.buildCommand ?? null;
        this.startCommand = init.startCommand ?? null;
        this.baseDir = init.baseDir ?? null;
        this.port = init.port ?? null;
        this.health = { ...(init.health ?? BuildSettings.CUSTOM_HEALTH) };
        this.volumes = init.volumes ?? [];
        this.releaseCommand = init.releaseCommand ?? null;
        this.postDeployCommand = init.postDeployCommand ?? null;
        this.submodules = init.submodules ?? true;
        this.lfs = init.lfs ?? true;
        this.network = init.network ?? null;
        this.flags = init.flags ?? {};
    }

    clone(): BuildSettings {
        const next = Object.create(BuildSettings.prototype) as BuildSettings;
        Object.assign(next, this, { health: { ...this.health }, volumes: [...this.volumes], flags: { ...this.flags } });
        return next;
    }

    /**
     * Rules for the settings as a request gives them, under $prefix (like "build." in the deploy
     * dialog, or nothing on the app's page). Every field may be left out.
     */
    static rules(prefix = ''): Record<string, unknown[]> {
        const command = ['nullable', 'string', `max:${BuildSettings.MAX_COMMAND}`];

        return {
            [`${prefix}method`]: ['sometimes', 'string', Rule.in([...BuildSettings.METHODS])],
            [`${prefix}dockerfile`]: ['sometimes', 'nullable', 'string', 'max:200', `regex:${BuildSettings.FILE_PATTERN}`],
            [`${prefix}target`]: ['sometimes', 'nullable', 'string', `regex:${BuildSettings.TARGET_PATTERN}`],
            [`${prefix}compose_file`]: ['sometimes', 'nullable', 'string', 'max:200', `regex:${DeployRequestPatterns.COMPOSE_FILE_PATTERN}`],
            [`${prefix}image`]: ['sometimes', 'nullable', 'string', 'max:300', `regex:${BuildSettings.IMAGE_PATTERN}`],
            [`${prefix}install_command`]: ['sometimes', ...command],
            [`${prefix}build_command`]: ['sometimes', ...command],
            [`${prefix}start_command`]: ['sometimes', ...command],
            [`${prefix}base_dir`]: ['sometimes', 'nullable', 'string', 'max:200', `regex:${DeployRequestPatterns.BASE_DIR_PATTERN}`],
            [`${prefix}port`]: ['sometimes', 'nullable', 'integer', 'between:1,65535'],
            [`${prefix}health`]: ['sometimes', 'array'],
            [`${prefix}health.enabled`]: ['sometimes', 'boolean'],
            [`${prefix}health.path`]: ['sometimes', 'string', 'max:200', 'regex:/^\\/[\\x21-\\x7e]*$/'],
            [`${prefix}health.expected_status`]: [
                'sometimes',
                'integer',
                (_attribute: string, value: unknown, fail: (message: string) => void): void => {
                    if (int(value) !== 0 && (int(value) < 100 || int(value) > 599)) {
                        fail('Use 0 for any answer below 500, or an HTTP status like 200.');
                    }
                },
            ],
            [`${prefix}health.timeout_secs`]: ['sometimes', 'integer', 'between:1,120'],
            [`${prefix}health.retries`]: ['sometimes', 'integer', 'between:1,60'],
            [`${prefix}health.start_period_secs`]: ['sometimes', 'integer', 'between:0,900'],
            [`${prefix}health.interval_secs`]: ['sometimes', 'nullable', 'integer', 'between:1,300'],
            [`${prefix}volumes`]: ['sometimes', 'array', `max:${BuildSettings.MAX_VOLUMES}`],
            [`${prefix}volumes.*`]: ['array:name,path,read_only'],
            [`${prefix}volumes.*.name`]: ['required', 'string', `regex:${BuildSettings.VOLUME_NAME_PATTERN}`, 'distinct'],
            [`${prefix}volumes.*.path`]: ['required', 'string', 'max:500', `regex:${BuildSettings.VOLUME_PATH_PATTERN}`, 'distinct'],
            [`${prefix}volumes.*.read_only`]: ['sometimes', 'boolean'],
            [`${prefix}release_command`]: ['sometimes', ...command],
            [`${prefix}post_deploy_command`]: ['sometimes', ...command],
            [`${prefix}submodules`]: ['sometimes', 'boolean'],
            [`${prefix}lfs`]: ['sometimes', 'boolean'],
        };
    }

    static messages(prefix = ''): Record<string, string> {
        return {
            [`${prefix}method.in`]: 'Choose Railpack, a Dockerfile, a Compose file or an image.',
            [`${prefix}dockerfile.regex`]: 'Give the Dockerfile’s path in the repository, like Dockerfile or docker/web.Dockerfile.',
            [`${prefix}target.regex`]: 'That isn’t a build stage name.',
            [`${prefix}compose_file.regex`]: 'Give the Compose file’s path in the repository, like compose.yaml.',
            [`${prefix}image.regex`]: 'Give an image like ghcr.io/you/app:1.4 or nginx:alpine.',
            [`${prefix}base_dir.regex`]: 'Give a folder in the repository, like apps/web.',
            [`${prefix}health.path.regex`]: 'Give a path starting with /, like /health.',
            [`${prefix}volumes.*.name.regex`]: 'Name it with lowercase letters, digits, dots, dashes and underscores, like data.',
            [`${prefix}volumes.*.name.distinct`]: 'Two volumes have that name.',
            [`${prefix}volumes.*.path.regex`]: 'Give a folder in the container, like /data.',
            [`${prefix}volumes.*.path.distinct`]: 'Two volumes go to that folder.',
        };
    }

    /** Settings a framework's build bakes into the page (NEXT_PUBLIC_ and the like). */
    static isPublic(name: string): boolean {
        return BuildSettings.PUBLIC_ENV.test(name);
    }

    /** The settings a deploy spec says, by name and switch. Values are never read out of it. */
    static fromSpec(spec: Bag): BuildSettings {
        const build = isRecord(spec.build) ? spec.build : null;
        const dockerfile = typeof spec.dockerfile === 'string' && spec.dockerfile !== '' ? spec.dockerfile : null;
        const compose = typeof spec.compose_file === 'string' && spec.compose_file !== '' ? spec.compose_file : null;
        const buildMethod = build?.method ?? null;
        const method =
            buildMethod === BuildSettings.IMAGE
                ? BuildSettings.IMAGE
                : buildMethod === BuildSettings.RAILPACK
                  ? BuildSettings.RAILPACK
                  : compose !== null
                    ? BuildSettings.COMPOSE
                    : dockerfile !== null && dockerfile.startsWith('.serveros/')
                      ? BuildSettings.TEMPLATE
                      : BuildSettings.DOCKERFILE;
        const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
        const health = isRecord(spec.health) ? spec.health : null;

        return new BuildSettings({
            method,
            dockerfile: method === BuildSettings.DOCKERFILE || method === BuildSettings.TEMPLATE ? (dockerfile ?? 'Dockerfile') : null,
            target: text(build?.target),
            composeFile: method === BuildSettings.COMPOSE ? compose : null,
            image: method === BuildSettings.IMAGE ? text(build?.image) : null,
            installCommand: text(build?.install_command),
            buildCommand: text(build?.build_command),
            startCommand: text(build?.start_command),
            baseDir: text(spec.base_dir),
            port: Number.isInteger(spec.port) ? (spec.port as number) : null,
            health:
                health === null
                    ? { ...BuildSettings.CUSTOM_HEALTH, enabled: false }
                    : {
                          enabled: true,
                          path: typeof health.path === 'string' ? health.path : '/',
                          expected_status: int(health.expected_status ?? 200),
                          timeout_secs: int(health.timeout_secs ?? 30),
                          retries: int(health.retries ?? 5),
                          start_period_secs: int(health.start_period_secs ?? 0),
                          interval_secs: health.interval_secs !== undefined && health.interval_secs !== null ? int(health.interval_secs) : null,
                      },
            volumes: (Array.isArray(spec.volumes) ? spec.volumes : isRecord(spec.volumes) ? Object.values(spec.volumes) : [])
                .map((v) => (isRecord(v) && typeof v.name === 'string' && typeof v.path === 'string' ? { name: v.name, path: v.path, ...(filled(v.read_only) ? { read_only: true } : {}) } : null))
                .filter((v): v is Volume => v !== null),
            releaseCommand: text(spec.release_command),
            postDeployCommand: text(spec.post_deploy_command),
            submodules: bool(build?.submodules ?? true),
            lfs: bool(build?.lfs ?? true),
            network: text(spec.network),
            flags: BuildSettings.flagsOf(spec),
        });
    }

    /**
     * Each setting's switches as a spec has them: in `env` is runtime, in `build.args` is build.
     * A spec from before build settings has no args, so only a framework's public settings
     * reached its build there.
     */
    static flagsOf(spec: Bag): Record<string, Flags> {
        const env = Object.keys(BuildSettings.map(spec.env));
        const build = isRecord(spec.build) ? spec.build : null;
        const args = build === null ? null : Object.keys(BuildSettings.map(build.args));
        const buildsCode = blank(spec.compose_file) && (build?.method ?? null) !== BuildSettings.IMAGE;

        const flags: Record<string, Flags> = {};
        for (const name of env) {
            put(flags, name, { build: args === null ? buildsCode && BuildSettings.isPublic(name) : args.includes(name), runtime: true });
        }
        for (const name of args ?? []) {
            if (ownKey(flags, name) === undefined) put(flags, name, { build: true, runtime: false });
        }

        return ksort(flags);
    }

    /** An edit: what the request names, over the settings the app has now. */
    with(data: Bag): BuildSettings {
        const next = this.clone();
        const has = (key: string) => Object.prototype.hasOwnProperty.call(data, key);
        const text = (key: string, current: string | null): string | null =>
            has(key) ? (typeof data[key] === 'string' && (data[key] as string).trim() !== '' ? (data[key] as string).trim() : null) : current;

        if (has('method') && typeof data.method === 'string') next.method = data.method;
        next.dockerfile = text('dockerfile', this.dockerfile);
        next.target = text('target', this.target);
        next.composeFile = text('compose_file', this.composeFile);
        next.image = text('image', this.image);
        next.installCommand = text('install_command', this.installCommand);
        next.buildCommand = text('build_command', this.buildCommand);
        next.startCommand = text('start_command', this.startCommand);
        next.baseDir = has('base_dir') ? (!blank(data.base_dir) ? strval(data.base_dir).replace(/^[ /\t]+|[ /\t]+$/g, '') : null) : this.baseDir;
        next.releaseCommand = text('release_command', this.releaseCommand);
        next.postDeployCommand = text('post_deploy_command', this.postDeployCommand);
        if (has('port')) next.port = data.port === null || data.port === '' ? null : int(data.port);
        if (isRecord(data.health)) {
            const health = data.health;
            const hh = (key: string) => Object.prototype.hasOwnProperty.call(health, key);
            // Setting how it's checked turns the check on, unless it says otherwise.
            next.health = {
                enabled: hh('enabled') ? bool(health.enabled) : this.health.enabled || Object.keys(health).length > 0,
                path: typeof health.path === 'string' ? health.path : this.health.path,
                expected_status: hh('expected_status') ? int(health.expected_status) : this.health.expected_status,
                timeout_secs: hh('timeout_secs') ? int(health.timeout_secs) : this.health.timeout_secs,
                retries: hh('retries') ? int(health.retries) : this.health.retries,
                start_period_secs: hh('start_period_secs') ? int(health.start_period_secs) : this.health.start_period_secs,
                interval_secs: hh('interval_secs') ? (health.interval_secs === null ? null : int(health.interval_secs)) : this.health.interval_secs,
            };
        }
        if (has('volumes') && (Array.isArray(data.volumes) || isRecord(data.volumes))) {
            const list = Array.isArray(data.volumes) ? data.volumes : Object.values(data.volumes);
            next.volumes = list.map((v) => {
                const volume = v as Bag;
                return { name: strval(volume.name), path: strval(volume.path).replace(/\/+$/, '') || '/', ...(filled(volume.read_only) ? { read_only: true } : {}) };
            });
        }
        for (const key of ['submodules', 'lfs'] as const) {
            if (has(key)) next[key] = bool(data[key]);
        }

        // Fields that only mean something for one method are dropped with it.
        if (next.method !== BuildSettings.RAILPACK) {
            next.installCommand = next.buildCommand = next.startCommand = null;
        }
        if (![BuildSettings.DOCKERFILE, BuildSettings.TEMPLATE].includes(next.method)) next.target = null;
        if (next.method === BuildSettings.DOCKERFILE) next.dockerfile ??= 'Dockerfile';

        return next;
    }

    static flagRules(): Record<string, unknown[]> {
        return {
            env_flags: ['sometimes', 'nullable', 'array', `max:${EnvFile.MAX_VARIABLES}`],
            'env_flags.*': ['string', Rule.in(['build', 'runtime', 'both'])],
        };
    }

    /**
     * Each setting's switches from a request: "build", "runtime" or "both" by name. Names not
     * given keep theirs (both, for a new one).
     *
     * @throws ValidationException
     */
    withFlags(given: Bag | unknown[], names: string[]): BuildSettings {
        const next = this.clone();
        const flags: Record<string, Flags> = {};
        for (const name of names) {
            put(flags, name, ownKey(this.flags, name) ?? { build: true, runtime: true });
        }
        const entries: [string | number, unknown][] = Array.isArray(given) ? given.map((v, i) => [i, v]) : Object.entries(given).map(([k, v]) => [/^(0|-?[1-9]\d*)$/.test(k) ? Number(k) : k, v]);
        for (const [name, choice] of entries) {
            if (typeof name !== 'string' || !pregMatch(EnvFile.NAME_PATTERN, name)) {
                throw ValidationException.withMessages({ env_flags: `${name} isn’t a setting name.` });
            }
            if (ownKey(flags, name) === undefined) continue;
            put(flags, name, { build: choice !== 'runtime', runtime: choice !== 'build' });
        }
        next.flags = ksort(flags);

        return next;
    }

    /**
     * Turns down what this machine's daemon can't do, and what doesn't fit together, keyed under $prefix.
     *
     * @throws ValidationException
     */
    async check(machine: Machine, prefix = '', hasRepo = true): Promise<void> {
        const { DaemonJobQueue } = await import('@/server/support/DaemonJobQueue');
        const errors: Record<string, string> = {};
        const isNew = DaemonJobQueue.canDeployBuild(machine);
        const old = `${machine.name}’s daemon is too old for this. It updates itself, or run “sudo serverosd update” on the server, then deploy again.`;

        if (!isNew) {
            const newOnly: Record<string, boolean> = {
                method: [BuildSettings.RAILPACK, BuildSettings.IMAGE].includes(this.method),
                target: this.target !== null,
                volumes: this.volumes.length > 0,
                release_command: this.releaseCommand !== null,
                post_deploy_command: this.postDeployCommand !== null,
                submodules: !this.submodules,
                lfs: !this.lfs,
                'health.expected_status': this.health.enabled && this.health.expected_status === 0,
                'health.start_period_secs': this.health.enabled && this.health.start_period_secs > 0,
                'health.interval_secs': this.health.enabled && this.health.interval_secs !== null,
                dockerfile: this.method === BuildSettings.DOCKERFILE && this.dockerfile !== null && this.dockerfile !== 'Dockerfile',
            };
            for (const [field, on] of Object.entries(newOnly)) {
                if (on) errors[prefix + field] = old;
            }
            for (const flags of Object.values(this.flags)) {
                if (!flags.runtime) {
                    errors.env_flags = old;
                    break;
                }
            }
        }

        if (this.method === BuildSettings.IMAGE && this.image === null) {
            errors[`${prefix}image`] = 'Give the image to run, like ghcr.io/you/app:1.4.';
        }
        if (!hasRepo && this.method !== BuildSettings.IMAGE) {
            errors[`${prefix}method`] = 'This app runs a prebuilt image, so there’s no code to build. Deploy the repository as a new app instead.';
        }
        if ([BuildSettings.COMPOSE, BuildSettings.IMAGE].includes(this.method) && this.baseDir !== null) {
            errors[`${prefix}base_dir`] = this.method === BuildSettings.COMPOSE ? 'A Compose file is named by its path instead: leave the folder empty.' : 'An image has no folder to build from: leave it empty.';
        }
        if (this.method === BuildSettings.COMPOSE) {
            for (const [field, set] of Object.entries({ volumes: this.volumes.length > 0, release_command: this.releaseCommand !== null, post_deploy_command: this.postDeployCommand !== null })) {
                if (set) errors[prefix + field] = 'A Compose app sets this in its Compose file.';
            }
        }
        if (this.port === null && !isNew && this.method !== BuildSettings.COMPOSE) {
            errors[`${prefix}port`] = 'Give the port the app listens on.';
        }
        if (!blank(this.baseDir) && !DaemonJobQueue.canBuildFromFolder(machine)) {
            errors[`${prefix}base_dir`] = `${machine.name}’s daemon is too old to build an app from a folder of its repository. It updates itself, or run “sudo serverosd update” on the server, then deploy again.`;
        }

        if (Object.keys(errors).length > 0) throw ValidationException.withMessages(errors);
    }

    /**
     * Writes these settings into a deploy spec, leaving its code, domains and settings' values as
     * they are. $new is whether the machine's daemon reads the new fields.
     */
    apply(input: Bag, isNew: boolean): Bag {
        const spec: Bag = { ...input };
        for (const key of ['build', 'volumes', 'release_command', 'post_deploy_command', 'network']) delete spec[key];
        let files = BuildSettings.map(spec.files);

        switch (this.method) {
            case BuildSettings.COMPOSE:
                spec.compose_file = this.composeFile ?? 'compose.yaml';
                delete spec.dockerfile;
                delete spec.base_dir;
                files = BuildSettings.withoutTemplateFiles(files);
                break;
            case BuildSettings.IMAGE:
                spec.repo = '';
                spec.commit = BuildSettings.imageCommit(strval(this.image));
                delete spec.dockerfile;
                delete spec.compose_file;
                delete spec.base_dir;
                files = {};
                break;
            case BuildSettings.RAILPACK:
                delete spec.dockerfile;
                delete spec.compose_file;
                files = BuildSettings.withoutTemplateFiles(files);
                break;
            case BuildSettings.TEMPLATE:
                delete spec.compose_file;
                if (spec.dockerfile === undefined || spec.dockerfile === null) spec.dockerfile = '.serveros/Dockerfile';
                break;
            default:
                delete spec.compose_file;
                spec.dockerfile = this.dockerfile ?? 'Dockerfile';
                files = BuildSettings.withoutTemplateFiles(files);
        }
        if (![BuildSettings.COMPOSE, BuildSettings.IMAGE].includes(this.method)) {
            if (this.baseDir !== null) {
                spec.base_dir = this.baseDir;
            } else {
                delete spec.base_dir;
            }
        }
        spec.files = files;

        spec.port = this.port ?? (isNew ? null : 80);
        spec.health = this.healthSpec(isNew);

        if (isNew) {
            if (this.method !== BuildSettings.COMPOSE) {
                const build: Bag = {
                    method: this.method === BuildSettings.RAILPACK ? BuildSettings.RAILPACK : this.method === BuildSettings.IMAGE ? BuildSettings.IMAGE : BuildSettings.DOCKERFILE,
                    image: this.method === BuildSettings.IMAGE ? this.image : null,
                    target: this.target,
                    install_command: this.installCommand,
                    build_command: this.buildCommand,
                    start_command: this.startCommand,
                    submodules: this.submodules,
                    lfs: this.lfs,
                };
                spec.build = Object.fromEntries(Object.entries(build).filter(([, value]) => value !== null));
                // Only ever set when chosen: an app deployed before keeps Docker's bridge.
                if (this.network !== null) spec.network = this.network;
                if (this.volumes.length > 0) spec.volumes = this.volumes.map((v) => ({ ...v }));
            }
            if (this.releaseCommand !== null) spec.release_command = this.releaseCommand;
            if (this.postDeployCommand !== null) spec.post_deploy_command = this.postDeployCommand;
        }

        return spec;
    }

    /**
     * Puts settings' values where their switches say, keeping the rest: runtime ones in `env`,
     * build ones in `build.args` (on daemons that read it), and a framework's public ones in the
     * build's .env.production.local too.
     *
     * @param port whether PORT is set from the port (always on a newer daemon)
     */
    applyValues(input: Bag, values: Record<string, string>, isNew: boolean, port = true): Bag {
        const spec: Bag = { ...input };
        // A Compose file and an image take every setting at runtime.
        const split = isNew && [BuildSettings.RAILPACK, BuildSettings.DOCKERFILE, BuildSettings.TEMPLATE].includes(this.method);
        let env: Record<string, string> = {};
        let args: Record<string, string> = {};
        for (const [name, value] of Object.entries(values)) {
            const flags = ownKey(this.flags, name) ?? { build: true, runtime: true };
            if (flags.runtime || !split) put(env, name, value);
            if (flags.build && split) put(args, name, value);
        }
        if (this.port !== null && (isNew || port)) env.PORT = String(this.port);
        if (this.method === BuildSettings.RAILPACK && !Object.prototype.hasOwnProperty.call(values, 'HOST')) env.HOST = '0.0.0.0';
        env = ksort(env);
        args = ksort(args);
        spec.env = env;
        if (isNew && isRecord(spec.build)) {
            const build = { ...spec.build };
            if (Object.keys(args).length > 0) {
                build.args = args;
            } else {
                delete build.args;
            }
            spec.build = build;
        }

        const files = BuildSettings.map(spec.files);
        delete files[BuildSettings.BUILD_ENV_FILE];
        if ([BuildSettings.DOCKERFILE, BuildSettings.TEMPLATE].includes(this.method)) {
            const lines: string[] = [];
            for (const [name, value] of Object.entries(values)) {
                if (BuildSettings.isPublic(name) && (ownKey(this.flags, name)?.build ?? true)) {
                    lines.push(`${name}="${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '')}"`);
                }
            }
            if (lines.length > 0) files[BuildSettings.BUILD_ENV_FILE] = `${lines.join('\n')}\n`;
        }
        spec.files = files;

        return spec;
    }

    /** Every setting's value a spec holds, from `env` and `build.args`, without the ones ServerOS adds itself. */
    static valuesOf(spec: Bag): Record<string, string> {
        const build = isRecord(spec.build) ? spec.build : {};

        return { ...BuildSettings.map(build.args), ...BuildSettings.map(spec.env) };
    }

    private healthSpec(isNew: boolean): Bag | null {
        if (!this.health.enabled) return null;
        const health: Bag = {
            path: this.health.path,
            expected_status: this.health.expected_status === 0 && !isNew ? 200 : this.health.expected_status,
            timeout_secs: this.health.timeout_secs,
            retries: this.health.retries,
        };
        if (isNew) {
            health.start_period_secs = this.health.start_period_secs;
            if (this.health.interval_secs !== null) health.interval_secs = this.health.interval_secs;
        }

        return health;
    }

    /** The release name an image deploys as: the same image, the same name. */
    static imageCommit(image: string): string {
        return createHash('sha1').update(`image\n${image}`).digest('hex');
    }

    private static withoutTemplateFiles(files: Record<string, string>): Record<string, string> {
        return Object.fromEntries(Object.entries(files).filter(([name]) => !name.startsWith('.serveros/')));
    }

    /** A map of scalars as strings (PHP's map()). */
    static map(value: unknown): Record<string, string> {
        if (value === null || value === undefined || typeof value !== 'object') return {};
        const out: Record<string, string> = {};
        for (const [key, item] of Object.entries(value as Bag)) {
            if (item === null || ['string', 'number', 'boolean'].includes(typeof item)) put(out, key, strval(item));
        }

        return out;
    }

    /** For the app's page and the API: the settings, with each setting's name and switches (never its value). */
    toArray(managed: Record<string, string> = {}): Bag {
        const own: Record<string, boolean> = { PORT: true, DOCKER_BRIDGE: true };

        return {
            method: this.method,
            dockerfile: this.dockerfile,
            target: this.target,
            composeFile: this.composeFile,
            image: this.image,
            installCommand: this.installCommand,
            buildCommand: this.buildCommand,
            startCommand: this.startCommand,
            baseDir: this.baseDir,
            port: this.port,
            health: {
                enabled: this.health.enabled,
                path: this.health.path,
                expectedStatus: this.health.expected_status,
                timeoutSecs: this.health.timeout_secs,
                retries: this.health.retries,
                startPeriodSecs: this.health.start_period_secs,
                intervalSecs: this.health.interval_secs,
            },
            volumes: this.volumes,
            releaseCommand: this.releaseCommand,
            postDeployCommand: this.postDeployCommand,
            submodules: this.submodules,
            lfs: this.lfs,
            network: this.network,
            variables: Object.entries(this.flags).map(([name, flags]) => ({
                name,
                build: flags.build,
                runtime: flags.runtime,
                from: ownKey(managed, name) ?? null,
                auto: ownKey(own, name) !== undefined || (name === 'HOST' && this.method === BuildSettings.RAILPACK),
            })),
        };
    }
}
