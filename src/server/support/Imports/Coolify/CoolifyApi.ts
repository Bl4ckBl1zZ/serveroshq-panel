/**
 * App\Support\Imports\Coolify\CoolifyApi (app/Support/Imports/Coolify/CoolifyApi.php): reads a
 * Coolify install (v4) through its API with a token that can read secrets (read and
 * read:sensitive), into the same snapshot as Dokploy's, so the preview, the move and the data
 * copy work the same. Coolify's resources become the snapshot's services:
 *
 * - an application: an app from its repository or image, or a Compose app when its build pack is
 *   Docker Compose;
 * - a service (one-click, or a Compose file pasted in): a Compose app from the file Coolify
 *   keeps, with its env (SERVICE_URL_*, SERVICE_PASSWORD_*);
 * - a database (PostgreSQL, MySQL, MariaDB, MongoDB, Redis or Valkey, KeyDB, Dragonfly,
 *   ClickHouse): a database with its credentials. An environment lists the first five; the rest
 *   come from the list of every database.
 *
 * Each keeps Coolify's uuid as its appName: it's the database's host on Coolify's network (what
 * apps' env names), and its container's name. Coolify has filled in shared variables
 * ({{project.X}}) in what it answers.
 */
import { ConnectionException, Http, type Response } from '@/server/httpClient';
import { rawurlencode } from '@/server/httpClient/php';
import { filterIp } from '@/server/laravel/ip';
import { strval, trim } from '@/server/laravel/php';
import { __, type Replace } from '@/server/laravel/translator';
import { EnvFile } from '@/server/support/Deploys/EnvFile';
import { ImageReference } from '@/server/support/Images/ImageReference';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { PinnedAddress } from '@/server/support/Integrations/PinnedAddress';
import { asList, isInt, parseUrl } from '@/server/support/Integrations/php';
import { dumpYaml, parseYaml } from '../Dokploy/DokployMove';
import { DokploySnapshot, type Snapshot } from '../Dokploy/DokploySnapshot';
import { ImportFailed } from '../ImportFailed';

type Row = Record<string, unknown>;

const TIMEOUT = 20;

/** Coolify's lists of databases in an environment, and the snapshot kind each is. */
const DATABASES: Record<string, string> = { postgresqls: 'postgres', mysqls: 'mysql', mariadbs: 'mariadb', mongodbs: 'mongo', redis: 'redis' };

/** Databases an environment doesn't list, by their type in the list of every database, and the snapshot kind each is. */
const OTHER_DATABASES = new Map<unknown, string>([
    ['standalone-keydb', 'keydb'],
    ['standalone-dragonfly', 'dragonfly'],
    ['standalone-clickhouse', 'clickhouse'],
]);

const BUILDS = ['static', 'dockerfile', 'railpack'];

const t = (text: string, replace: Replace = {}): string => __(text, replace);

const isMap = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);

/** An answer's rows, each with the uuid Coolify knows it by. */
const withUuid = (value: unknown): (Row & { uuid: string })[] => asList(value).filter((row): row is Row & { uuid: string } => isMap(row) && typeof row.uuid === 'string');

/** `$row['destination']['server']['uuid'] ?? null` */
const dig = (value: unknown, ...keys: string[]): unknown => keys.reduce<unknown>((at, key) => (isMap(at) ? (at[key] ?? null) : null), value);

const nonEmpty = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

class TooLarge extends Error {}

export class CoolifyApi {
    static readonly MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

    /** the databases an environment doesn't list, by the id of their environment, once asked for */
    private others: Map<number, Row[]> | null = null;

    /** Coolify's other servers, by uuid; its own host isn't one */
    private servers = new Map<string, { serverId: string; name: string; ipAddress: string | null }>();

    constructor(
        private readonly url: string,
        private readonly token: string,
    ) {}

    /** The address as kept: its scheme, host, port and path, without /api or a trailing slash. */
    static normalise(url: string): string | null {
        return PinnedAddress.normalise(url, '#/api(/.*)?$#');
    }

    async read(): Promise<Snapshot> {
        const version = await this.version();
        for (const server of withUuid(await this.list('/servers'))) {
            if (server.is_coolify_host !== true) {
                this.servers.set(server.uuid, {
                    serverId: server.uuid,
                    name: typeof server.name === 'string' ? server.name : 'Server',
                    ipAddress: typeof server.ip === 'string' && filterIp(server.ip) ? server.ip : null,
                });
            }
        }

        const trees: Row[] = [];
        let count = 0;
        let skipped = 0;
        for (const project of withUuid(await this.list('/projects'))) {
            const path = `/projects/${rawurlencode(project.uuid)}`;
            const detail = await this.get(path);
            const environments: Row[] = [];
            const services: Row[] = [];
            for (const environment of withUuid(dig(detail, 'environments'))) {
                environments.push({ environmentId: environment.uuid, name: environment.name ?? 'production', env: '' });
                const resources = await this.get(`${path}/${rawurlencode(environment.uuid)}`);
                if (!isMap(resources)) continue;
                const others = isInt(environment.id) ? ((await this.otherDatabases()).get(environment.id) ?? []) : [];
                const pending = this.pending(resources, others);
                // Each is asked about only once it's known to fit in what one import reads, so one past the limit
                // costs no calls; those are counted instead.
                const room = Math.max(0, DokploySnapshot.MAX_SERVICES - count);
                skipped += Math.max(0, pending.length - room);
                for (const row of pending.slice(0, room)) {
                    services.push({ ...(await row()), environmentId: environment.uuid });
                    count++;
                }
            }
            trees.push({
                project: { projectId: project.uuid, name: project.name ?? null, env: '' },
                tags: [],
                environments,
                services,
            });
        }

        return DokploySnapshot.make(trees, [...this.servers.values()], version, DokploySnapshot.capped(skipped));
    }

    /**
     * An environment's resources, each as what reads it in full into a row DokploySnapshot takes.
     *
     * @param others its databases the environment doesn't list
     */
    private pending(resources: Row, others: Row[]): (() => Promise<Row>)[] {
        const pending: (() => Promise<Row>)[] = [];
        for (const app of withUuid(resources.applications)) pending.push(() => this.application(app));
        for (const service of withUuid(resources.services)) pending.push(() => this.service(service));
        const seen = new Set<string>();
        for (const [list, kind] of Object.entries(DATABASES)) {
            for (const database of withUuid(resources[list])) {
                pending.push(() => this.database(kind, database));
                seen.add(database.uuid);
            }
        }
        for (const database of withUuid(others)) {
            const kind = OTHER_DATABASES.get(database.database_type);
            if (kind !== undefined && !seen.has(database.uuid)) pending.push(() => this.database(kind, database));
        }

        return pending;
    }

    /**
     * The workspace's KeyDB, Dragonfly and ClickHouse databases, by the id of their environment:
     * Coolify lists them only with every database. A Coolify without that call (it answers 404)
     * has none to add; any other failure fails the read, rather than leave them out unsaid.
     */
    private async otherDatabases(): Promise<Map<number, Row[]>> {
        if (this.others !== null) return this.others;
        const others = new Map<number, Row[]>();
        for (const database of await this.list('/databases', true)) {
            if (OTHER_DATABASES.has(database.database_type) && isInt(database.environment_id)) {
                others.set(database.environment_id, [...(others.get(database.environment_id) ?? []), database]);
            }
        }

        return (this.others = others);
    }

    private async application(app: Row & { uuid: string }): Promise<Row> {
        const uuid = app.uuid;
        const path = `/applications/${rawurlencode(uuid)}`;
        const answer = await this.get(path);
        const detail: Row = isMap(answer) ? { ...app, ...answer } : app;
        const pack = strval(detail.build_pack ?? 'nixpacks');
        const compose = pack === 'dockercompose';
        const listens = exposed(detail.ports_exposes);

        const row: Row = {
            kind: compose ? 'compose' : 'application',
            [compose ? 'composeId' : 'applicationId']: uuid,
            appName: uuid,
            name: detail.name ?? uuid,
            serverId: this.server(dig(detail, 'destination', 'server', 'uuid')),
            env: await this.env(`${path}/envs`, true),
            domains: domains(strval(detail.fqdn ?? ''), listens),
            ports: ports(strval(detail.ports_mappings ?? '')),
            mounts: await this.mounts(`${path}/storages`),
            port: listens,
            replicas: 1,
            // Counted as lists: Coolify keeps no redirects of its own, and basic auth is one setting.
            redirects: [],
            security: detail.is_http_basic_auth_enabled === true ? [true] : [],
            isPreviewDeploymentsActive: dig(detail, 'settings', 'is_preview_deployments_enabled') === true,
            registryUrl: null,
        };

        if (pack === 'dockerimage') {
            const image = strval(detail.docker_registry_image_name ?? '');
            const tag = strval(detail.docker_registry_image_tag ?? '');

            return { ...row, sourceType: 'docker', dockerImage: tag !== '' && !image.includes('@') ? `${image}:${tag}` : image };
        }

        const repo = strval(detail.git_repository ?? '').trim();
        // A Dockerfile written into Coolify, with no repository to build it from.
        if (repo === '') {
            return { ...row, sourceType: 'inline', buildType: pack };
        }
        const branch = strval(detail.git_branch ?? '') || null;
        const folder = trim(strval(detail.base_directory ?? ''), '/') || null;
        const source = strval(detail.source_type ?? '');
        const sourceId = detail.source_id ?? null;
        if (source.endsWith('GithubApp') && sourceId !== 0 && sourceId !== null) {
            const slash = repo.indexOf('/');
            Object.assign(row, {
                sourceType: 'github',
                owner: repo.split('/').find((piece) => piece !== '') ?? null,
                repository: slash === -1 ? null : repo.slice(slash + 1) || null,
                branch,
                buildPath: folder,
                githubId: strval(sourceId),
            });
        } else if (source.endsWith('GitlabApp')) {
            Object.assign(row, { sourceType: 'gitlab', gitlabPathNamespace: repo, gitlabBranch: branch, gitlabBuildPath: folder, gitlabId: strval(sourceId) });
        } else {
            // Coolify's own "Public GitHub" source (id 0) reads public repositories without an app.
            Object.assign(row, { sourceType: 'git', customGitUrl: gitUrl(repo, detail.private_key_id ?? null), customGitBranch: branch, customGitBuildPath: folder });
        }
        if (compose) {
            return { ...row, composeType: 'docker-compose', composePath: strval(detail.docker_compose_location ?? 'docker-compose.yaml').replace(/^\/+/, '') };
        }

        return {
            ...row,
            buildType: BUILDS.includes(pack) ? pack : 'nixpacks',
            dockerfile: pack === 'dockerfile' ? strval(detail.dockerfile_location ?? 'Dockerfile').replace(/^\/+/, '') : null,
        };
    }

    /**
     * A service, one-click or a Compose file pasted in: a Compose app from the file Coolify keeps.
     * Its domains are its containers' own.
     */
    private async service(service: Row & { uuid: string }): Promise<Row> {
        const uuid = service.uuid;
        const path = `/services/${rawurlencode(uuid)}`;
        const answer = await this.get(path);
        const detail: Row = isMap(answer) ? { ...service, ...answer } : service;
        const hosts: Row[] = [];
        for (const container of asList(detail.applications)) {
            if (!isMap(container) || typeof container.name !== 'string') continue;
            for (const domain of domains(strval(container.fqdn ?? ''), null)) hosts.push({ ...domain, serviceName: container.name });
        }
        const file = strval(detail.docker_compose_raw ?? '');
        // Every service has a Compose file: an empty one is one the token can't see.
        if (file === '' && 'docker_compose_raw' in detail) {
            throw hidden();
        }

        return {
            kind: 'compose',
            composeId: uuid,
            appName: uuid,
            name: detail.name ?? uuid,
            serverId: this.server(dig(detail, 'server', 'uuid')),
            sourceType: 'raw',
            composeType: 'docker-compose',
            composeFile: file !== '' ? declareVolumes(file) : null,
            env: await this.env(`${path}/envs`),
            domains: hosts,
            replicas: 1,
        };
    }

    private async database(kind: string, database: Row & { uuid: string }): Promise<Row> {
        const uuid = database.uuid;
        const path = `/databases/${rawurlencode(uuid)}`;
        const answer = await this.get(path);
        const d: Row = isMap(answer) ? { ...database, ...answer } : database;
        // Coolify always has a database's address; a token without read:sensitive gets it as null, with its passwords.
        if (d.internal_db_url === null) {
            throw hidden();
        }
        const s = (key: string): string | null => nonEmpty(d[key]);
        // Coolify's Redis runs Valkey unless it was set to Redis's own image: it moves as the Valkey it is.
        if (kind === 'redis' && ImageReference.parse(s('image') ?? '')?.repository === 'valkey/valkey') {
            kind = 'valkey';
        }

        return {
            kind,
            [`${kind}Id`]: uuid,
            appName: uuid,
            name: d.name ?? uuid,
            serverId: this.server(dig(d, 'destination', 'server', 'uuid')),
            dockerImage: s('image'),
            env: '',
            externalPort: d.is_public === true && /^\d+$/.test(strval(d.public_port ?? '')) ? Number(d.public_port) : null,
            mounts: await this.mounts(`${path}/storages`),
            ...credentials(kind, s),
        };
    }

    /**
     * A resource's own env, as Coolify filled it in, without its copy for preview deploys. A
     * variable with no value is one never set (a Compose file's ${NAME:-default}), so it's left
     * out and its default applies. An app whose every variable comes back without a value is one
     * the token can't see: a token without read:sensitive gets them that way.
     */
    private async env(path: string, app = false): Promise<string> {
        const lines = new Map<string, string>();
        let unset = 0;
        for (const variable of await this.list(path)) {
            const key = variable.key;
            if (typeof key !== 'string' || !/^[A-Za-z_][A-Za-z0-9_.]*$/.test(key) || variable.is_preview === true) {
                continue;
            }
            const value = variable.real_value ?? variable.value ?? null;
            if (!['string', 'number', 'boolean'].includes(typeof value)) {
                unset++;

                continue;
            }
            lines.set(key, EnvFile.line(key, isInt(value) ? String(value) : strval(value)));
        }
        if (app && lines.size === 0 && unset > 0) {
            throw hidden();
        }

        return [...lines.values()].join('\n');
    }

    /**
     * A resource's volumes, folders and files, as Dokploy's mounts are kept. Older Coolify versions
     * have no storages call (it answers 404): then it has none. Any other failure fails the read,
     * so nothing moves without volumes it has.
     */
    private async mounts(path: string): Promise<Row[]> {
        const storages = await this.get(path, { optional: true });
        const mounts: Row[] = [];
        for (const storage of asList(dig(storages, 'persistent_storages'))) {
            if (!isMap(storage) || typeof storage.mount_path !== 'string') continue;
            const host = nonEmpty(storage.host_path);
            mounts.push({ type: host !== null ? 'bind' : 'volume', volumeName: storage.name ?? null, hostPath: host, mountPath: storage.mount_path });
        }
        for (const file of asList(dig(storages, 'file_storages'))) {
            if (!isMap(file) || typeof file.mount_path !== 'string' || file.is_directory === true) continue;
            mounts.push({
                type: 'file',
                filePath: file.mount_path.replace(/\/+$/, '').split('/').pop(),
                content: typeof file.content === 'string' ? file.content : null,
                mountPath: file.mount_path,
            });
        }

        return mounts;
    }

    /** One of Coolify's other servers, or null for its own host, which is the machine the import moves to. */
    private server(uuid: unknown): string | null {
        return typeof uuid === 'string' && this.servers.has(uuid) ? uuid : null;
    }

    /** Coolify's version, which also tells it's Coolify answering. */
    private async version(): Promise<string> {
        const body = await this.get('/version', { raw: true });
        const m = /^v?(\d+\.\d+[0-9A-Za-z.-]*)$/.exec(trim(typeof body === 'string' ? body : '', ' \n"'));
        if (m === null) {
            throw notCoolify();
        }
        if (parseInt(m[1], 10) < 4) {
            throw new ImportFailed(t('ServerOS reads Coolify 4 and later. Update Coolify, then import it.'), 'url');
        }

        return m[1];
    }

    /** A call that answers with a list. */
    private async list(path: string, optional = false): Promise<Row[]> {
        const body = await this.get(path, { optional });

        return Array.isArray(body) ? body.filter(isMap) : [];
    }

    /**
     * What Coolify answered, decoded (or as text, for /version). A call that's optional answers
     * null when Coolify doesn't have it (404).
     */
    private async get(path: string, { raw = false, optional = false }: { raw?: boolean; optional?: boolean } = {}): Promise<unknown> {
        const address = `${this.url}/api/v1${path}`;
        let options: Record<string, unknown>;
        try {
            options = await PinnedAddress.options(address);
        } catch (e) {
            if (e instanceof IntegrationFailed) throw new ImportFailed(e.message, 'url');
            throw e;
        }

        const large = () => new ImportFailed(t('Coolify’s answer for :path was larger than ServerOS reads.', { path }));
        let response: Response;
        for (let attempt = 1; ; attempt++) {
            // Stopped once it's more than any answer of Coolify's needs, so a server answering forever can't fill the panel's memory.
            let tooLarge = false;
            const limit = {
                progress: (_total: number, received: number) => {
                    if (received > CoolifyApi.MAX_RESPONSE_BYTES) {
                        tooLarge = true;
                        throw new TooLarge('Too large.');
                    }
                },
            };
            try {
                response = await Http.withOptions({ ...options, ...limit })
                    .withToken(this.token)
                    .accept('application/json')
                    .timeout(TIMEOUT)
                    .get(address);
            } catch (e) {
                if (tooLarge) throw large();
                if (e instanceof ConnectionException) {
                    throw new ImportFailed(t('ServerOS couldn’t reach Coolify at that address. Check it’s right and that this panel can reach it.'), 'url');
                }
                throw e;
            }
            // Coolify limits how fast a token can call it; wait out a short limit.
            const wait = Math.trunc(Number(response.header('Retry-After') || 2)) || 0;
            if (response.status() === 429 && attempt < 4 && wait <= 10) {
                await new Promise((resolve) => setTimeout(resolve, Math.max(1, wait) * 1000));
                continue;
            }
            break;
        }

        const status = response.status();
        if (status === 401) {
            throw new ImportFailed(t('Coolify turned down that API token. Make a new one in Coolify under Keys & Tokens, API tokens, with read and read:sensitive.'), 'api_key');
        }
        if (status === 403) {
            throw new ImportFailed(
                t('Coolify’s API is off, or doesn’t take calls from this panel. In Coolify, turn on the API under Settings, Advanced, and allow this panel’s address.'),
                'url',
            );
        }
        if (status === 404 && optional) {
            return null;
        }
        if (status === 404 && (path === '/version' || path === '/projects')) {
            throw notCoolify();
        }
        // Counted as it arrives too, but a server that sends it all at once is only seen here.
        if (Buffer.byteLength(response.body()) > CoolifyApi.MAX_RESPONSE_BYTES) {
            throw large();
        }
        if (!response.successful()) {
            throw new ImportFailed(t('Coolify answered :path with an error (:status).', { path, status: String(status) }));
        }
        if (raw) {
            return response.body();
        }
        const body: unknown = response.json();
        if (body === null || body === undefined) {
            throw notCoolify();
        }

        return body;
    }
}

/** What apps reach a database at, and its logins, as Coolify lays each engine's out. */
function credentials(kind: string, s: (key: string) => string | null): Row {
    // Coolify leaves a Redis password out of its own field but keeps it in the database's address.
    const address = () => password(s('internal_db_url'));
    const fields: Record<string, () => Record<string, string | null>> = {
        postgres: () => ({ databaseName: s('postgres_db'), databaseUser: s('postgres_user'), databasePassword: s('postgres_password') }),
        mysql: () => ({
            databaseName: s('mysql_database'),
            databaseUser: s('mysql_user'),
            databasePassword: s('mysql_password'),
            databaseRootPassword: s('mysql_root_password'),
        }),
        mariadb: () => ({
            databaseName: s('mariadb_database'),
            databaseUser: s('mariadb_user'),
            databasePassword: s('mariadb_password'),
            databaseRootPassword: s('mariadb_root_password'),
        }),
        mongo: () => ({ databaseName: s('mongo_initdb_database'), databaseUser: s('mongo_initdb_root_username'), databasePassword: s('mongo_initdb_root_password') }),
        redis: () => ({ databasePassword: s('redis_password') ?? address() }),
        valkey: () => ({ databasePassword: s('redis_password') ?? address() }),
        keydb: () => ({ databasePassword: s('keydb_password') ?? address() }),
        dragonfly: () => ({ databasePassword: s('dragonfly_password') ?? address() }),
        clickhouse: () => ({ databaseName: s('clickhouse_db'), databaseUser: s('clickhouse_admin_user'), databasePassword: s('clickhouse_admin_password') }),
    };

    return Object.fromEntries(Object.entries(fields[kind]?.() ?? {}).filter(([, value]) => value !== null));
}

/**
 * Its domains: Coolify keeps them as one comma-separated line of addresses, a port on one being
 * the container's port it goes to.
 */
function domains(fqdn: string, fallback: number | null): { host: string; path: string; port: number | null; https: boolean }[] {
    return fqdn
        .split(',')
        .map((address) => address.trim())
        .filter((address) => address !== '')
        .flatMap((address) => {
            const parts = parseUrl(address.includes('://') ? address : `http://${address}`);
            const host = (parts?.host ?? '').toLowerCase();
            if (parts === null || host === '') return [];

            return [{ host, path: parts.path || '/', port: parts.port ?? fallback, https: (parts.scheme ?? 'http').toLowerCase() === 'https' }];
        });
}

/**
 * The Compose file with every named volume its services use declared: Coolify keeps a one-click
 * service's file without its top-level volumes and adds them when it deploys, and Compose won't
 * run a file that uses a volume it doesn't declare. A file it can't read is kept as it is, for
 * the move to say so.
 */
function declareVolumes(file: string): string {
    let compose: unknown;
    try {
        compose = parseYaml(file);
    } catch {
        return file;
    }
    if (!isMap(compose) || typeof compose.services !== 'object' || compose.services === null) {
        return file;
    }
    const declared = isMap(compose.volumes) ? compose.volumes : {};
    const missing: Row = {};
    for (const service of asList(compose.services)) {
        for (const volume of isMap(service) ? asList(service.volumes) : []) {
            // name:/path, not ./folder:/path, /folder:/path, ${VAR}:/path or an anonymous /path.
            let source: unknown = null;
            if (typeof volume === 'string' && volume.includes(':')) source = volume.split(':')[0];
            else if (isMap(volume) && (volume.type ?? 'volume') === 'volume') source = volume.source;
            if (typeof source === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(source) && !Object.hasOwn(declared, source)) {
                missing[source] = {};
            }
        }
    }
    if (Object.keys(missing).length === 0) {
        return file;
    }

    return dumpYaml({ ...compose, volumes: { ...declared, ...missing } }, 10);
}

/** The first port it says it listens on (Coolify's "3000,8080"). */
function exposed(value: unknown): number | null {
    const first = (typeof value === 'object' ? '' : strval(value ?? '')).split(',')[0].trim();
    const port = /^\d+$/.test(first) ? Number(first) : 0;

    return port > 0 && port < 65536 ? port : null;
}

/** Ports it publishes on the server, from Coolify's "8080:80,5353:53/udp". */
function ports(mappings: string): { publishedPort: number; targetPort: number; protocol: string }[] {
    return mappings.split(',').flatMap((mapping) => {
        const m = /^(?:[\d.]+:)?(\d+):(\d+)(?:\/(tcp|udp))?$/.exec(mapping.trim());

        return m === null ? [] : [{ publishedPort: Number(m[1]), targetPort: Number(m[2]), protocol: m[3] ?? 'tcp' }];
    });
}

/** A repository's address to clone: https for owner/name, as it is otherwise. */
function gitUrl(repo: string, privateKey: unknown): string {
    return privateKey === null && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) ? `https://github.com/${repo}` : repo;
}

/** The password in a database's address (redis://default:secret@host:6379/0). */
function password(url: string | null): string | null {
    const found = url === null ? null : (parseUrl(url)?.pass ?? null);
    if (found === null || found === '') return null;
    try {
        return decodeURIComponent(found);
    } catch {
        // A bare % in it: it isn't encoded.
        return found;
    }
}

function hidden(): ImportFailed {
    return new ImportFailed(
        t('That API token can’t see secrets, so the apps would move without their env and passwords. Make one in Coolify under Keys & Tokens, API tokens, with read and read:sensitive.'),
        'api_key',
    );
}

function notCoolify(): ImportFailed {
    return new ImportFailed(t('That address answered, but not like Coolify does. Check it’s the address you open Coolify at.'), 'url');
}
