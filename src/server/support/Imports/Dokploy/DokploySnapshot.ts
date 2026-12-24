/**
 * App\Support\Imports\Dokploy\DokploySnapshot (app/Support/Imports/Dokploy/DokploySnapshot.php):
 * what an import read from Dokploy, in one shape whichever way it was read (its API or an export
 * file; CoolifyApi reads Coolify into it too): projects, their environments and services, and the servers they run on. Secrets stay
 * in, which is why the snapshot is only ever stored encrypted and never sent to a page.
 */
import { __ } from '@/server/laravel/translator';
import { asList, isArray, isInt, mbSubstr, truthy } from '@/server/support/Integrations/php';

export interface SnapshotDomain {
    host: string;
    path: string;
    port: number | null;
    https: boolean;
    service: string | null;
}
export interface SnapshotMount {
    type: string;
    name: string | null;
    hostPath: string | null;
    filePath: string | null;
    content: string | null;
    mountPath: string;
}
export interface SnapshotPort {
    published: number;
    target: number;
    protocol: string;
}
export interface SnapshotService {
    id: string;
    kind: string;
    name: string;
    appName: string;
    server: string | null;
    source: string | null;
    repo: string | null;
    branch: string | null;
    path: string | null;
    gitProvider: boolean;
    image: string | null;
    build: string | null;
    dockerfile: string | null;
    composeType: string | null;
    composeFile: string | null;
    composePath: string | null;
    env: string;
    domains: SnapshotDomain[];
    mounts: SnapshotMount[];
    ports: SnapshotPort[];
    /** missing from what was read before Coolify could be */
    port?: number | null;
    replicas: number;
    redirects: number;
    security: number;
    previews: boolean;
    registry: boolean;
    database: Record<string, string>;
    externalPort: number | null;
}
export interface SnapshotEnvironment {
    id: string;
    name: string;
    env: string;
    services: SnapshotService[];
}
export interface SnapshotProject {
    id: string;
    name: string;
    env: string;
    tags: { name: string; color: string | null }[];
    environments: SnapshotEnvironment[];
}
export interface SnapshotServer {
    id: string;
    name: string;
    ip: string | null;
}
export interface Snapshot {
    version: string | null;
    projects: SnapshotProject[];
    servers: SnapshotServer[];
    warnings: string[];
}

type Row = Record<string, unknown>;

const isMap = (value: unknown): value is Row => isArray(value);
const row = (value: unknown): Row => (Array.isArray(value) ? Object.fromEntries(value.map((v, i) => [String(i), v])) : (value as Row));
const text = (value: unknown, fallback = ''): string => (typeof value === 'string' && value.trim() !== '' ? value : fallback);
const nonEmpty = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
/** count((array) $x) */
const countOf = (value: unknown): number => (value === null || value === undefined ? 0 : isArray(value) ? asList(value).length : 1);

export const DokploySnapshot = {
    KINDS: ['application', 'compose', 'postgres', 'mysql', 'mariadb', 'mongo', 'redis', 'valkey', 'keydb', 'dragonfly', 'clickhouse', 'libsql'] as readonly string[],

    /** The most services one import reads. */
    MAX_SERVICES: 300,

    /** The most an import keeps, as JSON: every service's settings and env, which is a few kilobytes each. */
    MAX_BYTES: 8 * 1024 * 1024,

    /**
     * @param trees one per project: a project row with its environments, and the services as export files list them (each with its kind and environmentId)
     */
    make(trees: unknown[], servers: unknown[] = [], version: string | null = null, warnings: string[] = []): Snapshot {
        const projects: SnapshotProject[] = [];
        let count = 0;
        let skipped = 0;
        for (const treeValue of trees) {
            const tree = isMap(treeValue) ? row(treeValue) : {};
            const project = isMap(tree.project) ? row(tree.project) : {};
            const environments = new Map<string, SnapshotEnvironment>();
            for (const environmentValue of asList(tree.environments)) {
                if (!isMap(environmentValue)) continue;
                const environment = row(environmentValue);
                if (typeof environment.environmentId !== 'string') continue;
                environments.set(environment.environmentId, {
                    id: environment.environmentId,
                    name: text(environment.name, 'production'),
                    env: text(environment.env),
                    services: [],
                });
            }
            for (const serviceValue of asList(tree.services)) {
                if (!isMap(serviceValue)) continue;
                if (count >= DokploySnapshot.MAX_SERVICES) {
                    skipped++;
                    continue;
                }
                const serviceRow = row(serviceValue);
                const environmentId = serviceRow.environmentId;
                const service = DokploySnapshot.service(serviceRow);
                if (service === null || typeof environmentId !== 'string' || !environments.has(environmentId)) continue;
                environments.get(environmentId)!.services.push(service);
                count++;
            }
            projects.push({
                id: text(project.projectId),
                name: text(project.name, 'Dokploy project'),
                env: text(project.env),
                tags: asList(tree.tags).flatMap((tagValue) => {
                    if (!isMap(tagValue)) return [];
                    const tag = row(tagValue);
                    return typeof tag.name === 'string' && tag.name !== '' ? [{ name: mbSubstr(tag.name, 0, 60), color: typeof tag.color === 'string' ? tag.color : null }] : [];
                }),
                environments: [...environments.values()],
            });
        }

        return {
            version,
            projects,
            servers: servers.flatMap((serverValue) => {
                const server = isMap(serverValue) ? row(serverValue) : {};
                if (typeof server.serverId !== 'string') return [];
                return [{ id: server.serverId, name: text(server.name, 'Server'), ip: nonEmpty(server.ipAddress) }];
            }),
            warnings: [...new Set([...warnings, ...DokploySnapshot.capped(skipped)])],
        };
    },

    /** Says so when there were more services than one import reads. */
    capped(skipped: number): string[] {
        if (skipped === 0) return [];

        return [__('ServerOS reads :max services at most, so :count more aren’t shown here.', { max: String(DokploySnapshot.MAX_SERVICES), count: String(skipped) })];
    },

    /** How many services a snapshot holds. */
    count(snapshot: Snapshot | Record<string, unknown>): number {
        let count = 0;
        for (const project of (snapshot as Snapshot).projects) {
            for (const environment of project.environments) {
                count += environment.services.length;
            }
        }

        return count;
    },

    service(source: Row): SnapshotService | null {
        const kind = source.kind;
        if (typeof kind !== 'string' || !DokploySnapshot.KINDS.includes(kind)) return null;
        const id = source[`${kind}Id`];
        const appName = source.appName;
        if (typeof appName !== 'string' || appName === '') return null;
        const app = kind === 'application' || kind === 'compose';
        const sourceType = app ? text(source.sourceType, kind === 'compose' ? 'raw' : 'docker') : null;
        const [repo, branch, path] = app ? repository(sourceType, source) : [null, null, null];

        return {
            id: typeof id === 'string' && id !== '' ? id : appName,
            kind,
            name: text(source.name, appName),
            appName,
            server: nonEmpty(source.serverId),
            source: sourceType,
            repo,
            branch,
            path,
            gitProvider: [source.githubId, source.gitlabId, source.giteaId, source.bitbucketId].some(truthy) || isArray(source.github) || isArray(source.gitlab),
            image: nonEmpty(source.dockerImage),
            build: kind === 'application' && sourceType !== 'docker' ? text(source.buildType, 'nixpacks') : null,
            dockerfile: nonEmpty(source.dockerfile),
            composeType: kind === 'compose' ? text(source.composeType, 'docker-compose') : null,
            composeFile: kind === 'compose' ? nonEmpty(source.composeFile) : null,
            composePath: kind === 'compose' ? nonEmpty(source.composePath) : null,
            env: text(source.env),
            domains: asList(source.domains).flatMap((value) => {
                if (!isMap(value)) return [];
                const d = row(value);
                if (typeof d.host !== 'string' || d.host === '' || d.domainType === 'preview') return [];
                return [{ host: d.host.toLowerCase(), path: nonEmpty(d.path) ?? '/', port: isInt(d.port) ? d.port : null, https: d.https === true, service: nonEmpty(d.serviceName) }];
            }),
            mounts: asList(source.mounts).flatMap((value) => {
                if (!isMap(value)) return [];
                const m = row(value);
                if (typeof m.mountPath !== 'string' || !['bind', 'volume', 'file'].includes(m.type as string)) return [];
                return [
                    {
                        type: m.type as string,
                        name: nonEmpty(m.volumeName),
                        hostPath: nonEmpty(m.hostPath),
                        filePath: nonEmpty(m.filePath),
                        content: typeof m.content === 'string' ? m.content : null,
                        mountPath: m.mountPath,
                    },
                ];
            }),
            ports: asList(source.ports).flatMap((value) => {
                if (!isMap(value)) return [];
                const p = row(value);
                if (!isInt(p.publishedPort) || !isInt(p.targetPort)) return [];
                return [{ published: p.publishedPort, target: p.targetPort, protocol: (p.protocol ?? 'tcp') === 'udp' ? 'udp' : 'tcp' }];
            }),
            // The port it listens on, when the platform keeps it apart from its domains (Coolify does).
            port: isInt(source.port) && source.port > 0 && source.port < 65536 ? source.port : null,
            replicas: isInt(source.replicas) ? Math.max(1, source.replicas) : 1,
            redirects: countOf(source.redirects),
            security: countOf(source.security),
            previews: source.isPreviewDeploymentsActive === true,
            registry: [source.registryId, source.registry, source.registryUrl].some(truthy),
            database: Object.fromEntries(
                (
                    [
                        ['name', source.databaseName],
                        ['user', source.databaseUser],
                        ['password', source.databasePassword],
                        ['rootPassword', source.databaseRootPassword],
                    ] as [string, unknown][]
                ).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== ''),
            ),
            externalPort: isInt(source.externalPort) ? source.externalPort : null,
        };
    },
};

/** Where an app's code comes from: a repository it names, its branch, and the folder in it to build. */
function repository(source: string | null, r: Row): [string | null, string | null, string | null] {
    const s = (key: string): string | null => (typeof r[key] === 'string' && (r[key] as string).trim() !== '' ? (r[key] as string).trim() : null);
    const join = (owner: string | null, name: string | null): string | null => (owner !== null && name !== null ? `${owner}/${name}` : name);

    switch (source) {
        case 'github':
            return [join(s('owner'), s('repository')), s('branch'), s('buildPath')];
        case 'gitlab':
            return [s('gitlabPathNamespace') ?? join(s('gitlabOwner'), s('gitlabRepository')), s('gitlabBranch'), s('gitlabBuildPath')];
        case 'gitea':
            return [join(s('giteaOwner'), s('giteaRepository')), s('giteaBranch'), s('giteaBuildPath')];
        case 'bitbucket':
            return [join(s('bitbucketOwner'), s('bitbucketRepositorySlug') ?? s('bitbucketRepository')), s('bitbucketBranch'), s('bitbucketBuildPath')];
        case 'git':
            return [s('customGitUrl'), s('customGitBranch'), s('customGitBuildPath')];
        default:
            return [null, null, null];
    }
}
