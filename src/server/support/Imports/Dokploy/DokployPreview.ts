/**
 * App\Support\Imports\Dokploy\DokployPreview (app/Support/Imports/Dokploy/DokployPreview.php):
 * what an import would do with each Dokploy service: the ServerOS app it becomes, and whether
 * it's ready to move, needs something first (a git connection, a server joined, a domain
 * freed), or can't move yet. It reads the snapshot and the workspace and changes nothing.
 *
 * PHP builds its state in the constructor; the queries are async here, so build() reads it.
 */
import { __, type Replace } from '@/server/laravel/translator';
import type { GitHubInstallation } from '@/server/models/GitHubInstallation';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { GitLabRepositories } from '@/server/support/Integrations/GitLab/GitLabRepositories';
import { Placement } from '@/server/support/Projects/Placement';
import { DokployMove, parseYaml } from './DokployMove';
import type { Snapshot, SnapshotService } from './DokploySnapshot';

/** Where a Compose file keeps its data, for a copy run here (composeData()). */
export interface ComposeData {
    shared: string[];
    wiped: string[];
    outside: string[];
    kept: string[];
    own: boolean;
}

export interface PreviewNote {
    tone: string;
    text: string;
}

export interface PreviewRow {
    key: string;
    project: string;
    environment: string;
    name: string;
    kind: string;
    type: string;
    from: string | null;
    target: string;
    state: string;
    notes: PreviewNote[];
    domains: string[];
    server: string | null;
}

export interface Preview {
    rows: PreviewRow[];
    counts: { ready: number; input: number; skip: number };
    projects: number;
    domains: number;
    databases: number;
    warnings: string[];
}

export const DATABASES: Record<string, string> = {
    postgres: 'PostgreSQL',
    mysql: 'MySQL',
    mariadb: 'MariaDB',
    mongo: 'MongoDB',
    redis: 'Redis',
    valkey: 'Valkey',
    keydb: 'KeyDB',
    dragonfly: 'Dragonfly',
    clickhouse: 'ClickHouse',
    libsql: 'LibSQL',
};

/** Where the daemon keeps each app's folder: a Compose app runs from compose/ in it. */
const APPS = '/var/lib/serveros/apps';

const BUILDERS: Record<string, string> = { nixpacks: 'Nixpacks', heroku_buildpacks: 'Heroku buildpacks', paketo_buildpacks: 'Paketo buildpacks', static: 'a static build' };

const has = (record: Record<string, unknown>, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

const isMap = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const isScalar = (value: unknown): value is string | number | boolean => ['string', 'number', 'boolean'].includes(typeof value);

/** (array) $value: a list or a map's values, a scalar on its own, nothing for null. */
function asArray(value: unknown): unknown[] {
    if (value === null || value === undefined) return [];
    if (Array.isArray(value)) return value;

    return isMap(value) ? Object.values(value) : [value];
}

/** (string) $value */
function phpString(value: unknown): string {
    if (value === null || value === undefined || value === false) return '';
    if (value === true) return '1';

    return typeof value === 'object' ? 'Array' : String(value);
}

/** ! empty($value) */
function phpTruthy(value: unknown): boolean {
    if (value === null || value === undefined || value === false || value === 0 || value === '' || value === '0') return false;
    if (Array.isArray(value)) return value.length > 0;

    return !(isMap(value) && Object.keys(value).length === 0);
}

/** PHP's strtok($s, '/'): the first piece that isn't empty, or false. */
const firstPiece = (value: string): string | false => value.split('/').find((piece) => piece !== '') ?? false;

export class DokployPreview {
    static readonly READY = 'ready';
    static readonly INPUT = 'input';
    static readonly SKIP = 'skip';

    private names: string[] = [];

    /** domain => the app on the machine that serves it */
    private domains: Record<string, string> = {};

    /** domain => the app in this import that takes it first */
    private claimed: Record<string, string> = {};

    /** GitHub account => whether it's limited to chosen repositories */
    private githubAccounts: Record<string, boolean> = {};

    private gitlab = false;

    /** Dokploy server id => the workspace machine at its address */
    private joined: Record<string, Machine> = {};

    private serverNames: Record<string, string> = {};

    /**
     * @param own apps this import already put on the machine, which don't count as taken
     * @param pinned the name each service this import is moving or has moved has, by key: it keeps it, and nothing else gets it
     * @param platform the name of the platform it was read from (Platform.name), in what it says
     */
    constructor(
        private readonly snapshot: Snapshot | Record<string, unknown>,
        private readonly workspace: Workspace,
        private readonly machine: Machine | null,
        private readonly own: string[] = [],
        private readonly pinned: Record<string, string> = {},
        private readonly platform: string = 'Dokploy',
    ) {}

    private async boot(): Promise<void> {
        const machine = this.machine;
        this.names =
            machine === null ? [] : [...new Set([...(await Placement.taken(machine)).services.filter((name) => !this.own.includes(name)), ...Object.values(this.pinned)])];
        this.domains = {};
        if (machine !== null) {
            for (const { domain, app } of await Placement.domains(machine)) {
                // array_column keeps the last app for a domain; one of this import's own is left out.
                if (this.own.includes(app)) delete this.domains[domain];
                else this.domains[domain] = app;
            }
        }
        for (const installation of (await this.workspace.githubInstallations().get()) as GitHubInstallation[]) {
            const login = installation.account_login.toLowerCase();
            // One unlimited installation for the account is enough.
            this.githubAccounts[login] = (this.githubAccounts[login] ?? true) && installation.repository_ids !== null;
        }
        this.gitlab = await this.workspace.integrations().where('provider', GitLabRepositories.PROVIDER).exists();
        const machines = (await this.workspace.machines().select('id', 'name', 'ip_address').get()) as Machine[];
        for (const server of (this.snapshot as Snapshot).servers) {
            this.serverNames[server.id] = server.name;
            const match = server.ip === null ? undefined : machines.find((m) => m.ip_address === server.ip);
            if (match !== undefined) this.joined[server.id] = match;
        }
    }

    async build(): Promise<Preview> {
        await this.boot();
        const snapshot = this.snapshot as Snapshot;
        const rows: PreviewRow[] = [];
        for (const project of snapshot.projects) {
            for (const environment of project.environments) {
                for (const service of environment.services) {
                    rows.push(this.row(project.name, environment.name, service));
                }
            }
        }
        const count = (state: string) => rows.filter((row) => row.state === state).length;
        const warnings = [...snapshot.warnings];
        if (rows.some((row) => ['application', 'compose'].includes(row.kind) && row.state !== DokployPreview.SKIP)) {
            // Its databases here are new, but what it reaches outside the machine is the one Dokploy's copy uses.
            warnings.push(
                t('A moved app runs next to :platform’s copy with the same env, so both copies use anything outside the machine at once: a managed database, a queue, S3, scheduled jobs, mail.', {
                    platform: this.platform,
                }),
            );
        }

        return {
            rows,
            counts: { ready: count(DokployPreview.READY), input: count(DokployPreview.INPUT), skip: count(DokployPreview.SKIP) },
            projects: snapshot.projects.length,
            domains: rows.reduce((sum, row) => sum + row.domains.length, 0),
            databases: rows.filter((row) => has(DATABASES, row.kind)).length,
            warnings,
        };
    }

    private row(project: string, environment: string, service: SnapshotService): PreviewRow {
        const kind = service.kind;
        const blocked: string[] = [];
        const needs: string[] = [];
        const notes: PreviewNote[] = [];

        if (service.server !== null && !has(this.joined, service.server)) {
            needs.push(t('Runs on the :platform server :name. Join it to ServerOS first.', { name: this.serverNames[service.server] ?? service.server, platform: this.platform }));
        }

        if (kind === 'application' || kind === 'compose') {
            const repo = service.repo ?? '';
            let git: [string, string] | null;
            switch (service.source) {
                case 'github':
                    git = this.hasGitHub(service.repo)
                        ? null
                        : [DokployPreview.INPUT, t('Connect GitHub for :owner so ServerOS can build it.', { owner: firstPiece(repo) || 'this repository' })];
                    break;
                case 'gitlab':
                    git = this.gitlab ? null : [DokployPreview.INPUT, t('Connect GitLab so ServerOS can build it.')];
                    break;
                case 'gitea':
                    git = [DokployPreview.SKIP, t('Apps from Gitea can’t be imported yet.')];
                    break;
                case 'bitbucket':
                    git = [DokployPreview.SKIP, t('Apps from Bitbucket can’t be imported yet.')];
                    break;
                case 'git':
                    // Over https it may well be public; over SSH it needs a key.
                    git = repo.startsWith('http')
                        ? ['warn', t('If :repo is private, add a ServerOS deploy key to it.', { repo: DokployPreview.bare(service.repo) ?? '' })]
                        : [DokployPreview.INPUT, t('Add a ServerOS deploy key to :repo.', { repo: DokployPreview.bare(service.repo) ?? 'its repository' })];
                    break;
                case 'drop':
                    git = [DokployPreview.INPUT, t('It was deployed from an uploaded file. Upload its code again.')];
                    break;
                case 'inline':
                    // Coolify: a Dockerfile written into it, with no repository to build from.
                    git = [
                        DokployPreview.SKIP,
                        t('It builds from a Dockerfile kept in :platform, not a repository. Put the Dockerfile in a repository, then read it again.', { platform: this.platform }),
                    ];
                    break;
                default:
                    git = null;
            }
            const owner = repo.split('/')[0];
            if (service.source === 'github' && git === null && (this.githubAccounts[owner.toLowerCase()] ?? false) === true) {
                notes.push({ tone: 'warn', text: t('ServerOS’s GitHub app sees only chosen repositories of :owner. Check :repo is one of them.', { owner, repo }) });
            }
            if (git !== null && git[0] === DokployPreview.SKIP) blocked.push(git[1]);
            else if (git !== null && git[0] === DokployPreview.INPUT) needs.push(git[1]);
            else if (git !== null) notes.push({ tone: 'warn', text: git[1] });
            if (service.registry) needs.push(t('Sign in to its image registry again in ServerOS.'));
        }
        if (kind === 'application' && service.build !== null && has(BUILDERS, service.build)) {
            notes.push({ tone: 'warn', text: t('Builds with Railpack instead of :builder.', { builder: BUILDERS[service.build] }) });
        }
        if (kind === 'compose' && DokployPreview.clashes(service.composeFile)) {
            notes.push({
                tone: 'warn',
                text: t('Its Compose file publishes ports on the machine or names its containers, which :platform’s copy is still using, so it may not start until :platform’s copy stops.', {
                    platform: this.platform,
                }),
            });
        }
        const target = this.pinned[`${kind}:${service.id}`] ?? this.target(service.name, service.appName);
        if (kind === 'compose') {
            // Where its data is depends on the folder the daemon runs it from, which is named after the app.
            const data = DokployPreview.composeData(service.composeFile, target);
            needs.push(...DokployPreview.composeWaits(data, this.platform));
            if (data.own) {
                notes.push({ tone: 'warn', text: t('Its volumes start empty here. Their files stay with :platform’s copy.', { platform: this.platform }) });
            }
            for (const path of data.kept) {
                notes.push({ tone: 'warn', text: t('Its folder :path starts empty here. :platform’s copy keeps its files.', { path, platform: this.platform }) });
            }
        }
        if (kind === 'compose' && service.composeType === 'stack') {
            notes.push({ tone: 'warn', text: t('A Swarm stack: it runs as Compose, without its deploy: settings.') });
        }
        // A database here runs its engine's official image on Dokploy's tag; an image with more in it (pgvector,
        // PostGIS) or from elsewhere may hold data that image can't load.
        if (DokployMove.isDatabase(kind) && service.image !== null && DokployMove.officialTag(service) === null) {
            needs.push(
                t('It runs :image, not the official :engine image ServerOS uses, so its data might not load here. Move it yourself, or use the official image in :platform and read it again.', {
                    image: service.image,
                    engine: DATABASES[kind],
                    platform: this.platform,
                }),
            );
        }
        if (kind === 'libsql') {
            notes.push({ tone: 'warn', text: t('Runs from its image, since ServerOS has no LibSQL template.') });
        }
        // ServerOS's ClickHouse publishes its HTTP port; Coolify's address for it is the native one.
        if (kind === 'clickhouse') {
            notes.push({ tone: 'warn', text: t('It takes HTTP on port 8123 here. Apps that use its native port 9000 need pointing at it once it’s moved.') });
        }
        if (service.replicas > 1) {
            notes.push({ tone: 'warn', text: t('Runs as one container instead of :count replicas.', { count: String(service.replicas) }) });
        }
        // Only a named volume comes along, as a new one of the app's own: what's in Dokploy's stays there. A database's
        // data moves in a later step.
        for (const mount of service.mounts) {
            if (mount.type === 'volume' && DokployMove.isDatabase(kind)) {
                continue;
            }
            notes.push({
                tone: 'warn',
                text:
                    mount.type === 'bind'
                        ? t('Its bind mount of :from at :to doesn’t come along, so it starts without those files.', { from: mount.hostPath ?? '', to: mount.mountPath })
                        : mount.type === 'file'
                          ? t('Its file at :path doesn’t come along. Add it again after it moves.', { path: mount.mountPath })
                          : t('Its volume at :path starts empty here. Its files stay with :platform’s copy.', { path: mount.mountPath, platform: this.platform }),
            });
        }
        const published = service.ports.map((p) => p.published);
        if (service.externalPort !== null) published.push(service.externalPort);
        if (published.length > 0) {
            notes.push({ tone: 'warn', text: t('Its open port :ports isn’t opened on ServerOS. Apps in the project still reach it.', { ports: published.join(', ') }) });
        }
        if (service.redirects > 0 || service.security > 0) {
            notes.push({ tone: 'warn', text: t('Set up its redirects and basic auth again after it moves.') });
        }
        if (service.previews) {
            notes.push({ tone: 'info', text: t('Preview deployments become this project’s previews.') });
        }

        const hosts = [...new Set(service.domains.map((d) => d.host))];
        for (const host of hosts) {
            if (has(this.domains, host)) {
                needs.push(t(':domain is already served by :app on this machine.', { domain: host, app: this.domains[host] }));
            } else if (has(this.claimed, host)) {
                needs.push(t(':domain is also used by :app in this import. A domain goes to one app on a machine.', { domain: host, app: this.claimed[host] }));
            }
        }

        if (blocked.length === 0) {
            for (const host of hosts) {
                if (!has(this.claimed, host)) this.claimed[host] = target;
            }
        }
        if (target !== DokployPreview.slug(service.name, service.appName)) {
            notes.push({ tone: 'info', text: t('Named :name, since that name is taken.', { name: target }) });
        }

        const state = blocked.length > 0 ? DokployPreview.SKIP : needs.length > 0 ? DokployPreview.INPUT : DokployPreview.READY;

        return {
            key: `${kind}:${service.id}`,
            project,
            environment,
            name: service.name,
            kind,
            type: DATABASES[kind] ?? (kind === 'compose' ? 'Compose' : 'App'),
            from: this.from(service),
            target,
            state,
            notes: [...blocked.map((text) => ({ tone: 'bad', text })), ...needs.map((text) => ({ tone: 'input', text })), ...notes],
            domains: hosts,
            server: service.server === null ? null : (this.joined[service.server]?.name ?? this.serverNames[service.server] ?? null),
        };
    }

    /** Where a service comes from, in a few words: a repository and branch, or an image. */
    private from(service: SnapshotService): string | null {
        const repo = DokployPreview.bare(service.repo);
        if (repo !== null) return service.branch === null ? repo : `${repo} @ ${service.branch}`;
        if (service.image !== null) return service.image;
        if (service.source === 'raw') return t('Compose file in :platform', { platform: this.platform });
        if (service.source === 'drop') return t('Uploaded code');

        return null;
    }

    /**
     * A repository address without the credentials a git URL can carry: a user and token
     * (https://user:token@host/repo.git), or a query or fragment (?token=...).
     */
    static bare(repo: string | null): string | null {
        return repo === null ? null : repo.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1').replace(/[?#][\s\S]*$/, '');
    }

    private hasGitHub(repo: string | null): boolean {
        const owner = String(firstPiece(repo ?? '') || '').toLowerCase();

        return owner !== '' && has(this.githubAccounts, owner);
    }

    /**
     * The app name it takes on ServerOS: its Dokploy name, made one ServerOS accepts, with a
     * number on the end when the machine or this import already has it.
     */
    private target(name: string, appName: string): string {
        const base = DokployPreview.slug(name, appName);
        let target = base;
        for (let n = 2; this.names.includes(target); n++) {
            const suffix = `-${n}`;
            target = base.slice(0, 63 - suffix.length) + suffix;
        }
        this.names.push(target);

        return target;
    }

    /** Whether a Compose file publishes a port on the machine, or names a container: both are the ones Dokploy's running copy has. */
    private static clashes(file: string | null): boolean {
        let compose: unknown;
        try {
            compose = file === null ? null : parseYaml(file);
        } catch {
            return false;
        }
        for (const definition of isMap(compose) ? asArray(compose.services) : []) {
            if (!isMap(definition)) continue;
            if (definition.container_name !== undefined && definition.container_name !== null) {
                return true;
            }
            for (const port of asArray(definition.ports)) {
                // "8080:80", "127.0.0.1:8080:80" or { published: 8080 }; a bare "80" publishes nothing fixed.
                if ((isMap(port) && port.published !== undefined && port.published !== null) || (isScalar(port) && String(port).includes(':'))) {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * Where a Compose file keeps its data, for a copy run here as `app`.
     *
     * - Shared: what Dokploy's running copy has open too. Host paths it mounts (an absolute one,
     *   or one from a variable); volumes it takes from outside the file, gives a name, or puts on
     *   a host path, a share or another driver; and volumes it takes from other containers.
     * - Wiped: folders inside the one the daemon runs it from, which every deploy replaces with
     *   an empty one.
     * - Outside: folders above the app's own, where other apps keep theirs.
     * - Kept: folders in the app's own one, beside where it runs from, which last from deploy to
     *   deploy and are its alone.
     * - Own: volumes of its own, which a copy here gets new and empty.
     */
    static composeData(file: string | null, app: string): ComposeData {
        const data: ComposeData = { shared: [], wiped: [], outside: [], kept: [], own: false };
        let compose: unknown;
        try {
            compose = file === null ? null : parseYaml(file);
        } catch {
            return data;
        }
        if (!isMap(compose) && !Array.isArray(compose)) {
            return data;
        }
        const root = isMap(compose) ? compose : {};
        const volumes = root.volumes;
        for (const [name, definition] of isMap(volumes) ? Object.entries(volumes) : Array.isArray(volumes) ? volumes.map((v, i) => [String(i), v] as const) : []) {
            if (
                isMap(definition) &&
                (phpTruthy(definition.external) ||
                    (definition.name !== undefined && definition.name !== null) ||
                    phpTruthy(definition.driver_opts) ||
                    (definition.driver !== undefined && definition.driver !== null && definition.driver !== 'local'))
            ) {
                data.shared.push(name);
            }
        }
        // The daemon runs a Compose app from compose/ in the app's folder, and puts a new one there on every deploy.
        const folder = `${APPS}/${app}`;
        const base = `${folder}/compose`;
        for (const definition of asArray(root.services)) {
            if (!isMap(definition)) continue;
            for (const from of asArray(definition.volumes_from)) {
                // "service[:mode]" or "container:name[:mode]".
                data.shared.push(`volumes_from: ${phpString(from).replace(/:(ro|rw)$/, '')}`);
            }
            for (const volume of asArray(definition.volumes)) {
                // "source:target[:mode]", or { type, source, target }; a target alone is an anonymous volume.
                let type: string | null;
                let source: string | null;
                if (isMap(volume)) {
                    type = phpString(volume.type ?? 'volume');
                    source = isScalar(volume.source) ? phpString(volume.source) : null;
                } else {
                    type = null;
                    const text = phpString(volume);
                    source = text.includes(':') ? text.split(':')[0] : null;
                }
                if (source === null || source === '' || type === 'tmpfs') {
                    continue;
                }
                type ??= /^[/.~$]/.test(source) ? 'bind' : 'volume';
                if (type !== 'bind') {
                    data.own = data.own || !data.shared.includes(source);

                    continue;
                }
                if (/^[/~$]/.test(source)) {
                    data.shared.push(source);

                    continue;
                }
                const path = DokployPreview.resolve(base, source);
                if (path === base || path.startsWith(`${base}/`)) data.wiped.push(source);
                else if (path === folder || path.startsWith(`${folder}/`)) data.kept.push(source);
                else data.outside.push(source);
            }
        }

        return {
            shared: [...new Set(data.shared)],
            wiped: [...new Set(data.wiped)],
            outside: [...new Set(data.outside)],
            kept: [...new Set(data.kept)],
            own: data.own,
        };
    }

    /** A relative path from the folder `base`, with its "." and ".." worked out. */
    private static resolve(base: string, path: string): string {
        const parts: string[] = [];
        for (const segment of `${base}/${path}`.split('/')) {
            if (segment === '..') parts.pop();
            else if (segment !== '' && segment !== '.') parts.push(segment);
        }

        return `/${parts.join('/')}`;
    }

    /** Why a Compose app waits, from where it keeps its data: on what Dokploy's copy has open, in the folder every deploy empties, or among other apps'. */
    static composeWaits(data: ComposeData, platform = 'Dokploy'): string[] {
        const waits: string[] = [];
        if (data.shared.length > 0) {
            waits.push(
                t('Its Compose file uses :what, which :platform’s copy also uses, and two copies on the same files can corrupt them. Give it volumes of its own in :platform, then read it again.', {
                    what: data.shared.join(', '),
                    platform,
                }),
            );
        }
        if (data.wiped.length > 0) {
            waits.push(
                t('Its Compose file keeps files in :paths, in the folder ServerOS empties on every deploy. Give it a named volume in :platform, then read it again.', {
                    paths: data.wiped.join(', '),
                    platform,
                }),
            );
        }
        if (data.outside.length > 0) {
            waits.push(
                t('Its Compose file mounts :paths, outside its own folder on the machine, where other apps keep their files. Give it a named volume in :platform, then read it again.', {
                    paths: data.outside.join(', '),
                    platform,
                }),
            );
        }

        return waits;
    }

    static slug(name: string, fallback: string): string {
        for (const candidate of [name, fallback]) {
            let slug = candidate
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-+|-+$/g, '');
            if (slug !== '') {
                if (!/^[a-z]/.test(slug)) slug = `app-${slug}`;

                return slug.slice(0, 63).replace(/-+$/, '');
            }
        }

        return 'app';
    }
}

function t(text: string, replace: Replace = {}): string {
    return __(text, replace);
}
