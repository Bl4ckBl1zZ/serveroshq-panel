/**
 * App\Support\Projects\ProjectData (app/Support/Projects/ProjectData.php): copying a
 * database's data from the environment it was copied from. The copy runs in the new
 * database's container (service_exec), reaching the original over Docker's bridge or the
 * project network, with the original's login in the job's env, never in its command.
 */
import { rawurlencode } from '@/server/httpClient/php';
import { transaction } from '@/server/db';
import type { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { intval } from '@/server/laravel/php';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import type { ProjectMachine } from '@/server/models/ProjectMachine';
import { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Deploys } from '@/server/mcp/tools/Deploy/Deploys';
import { DaemonFacts } from '@/server/support/DaemonFacts';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { SecretReferences } from '@/server/support/Integrations/OpenBao/SecretReferences';
import { mbSubstr } from '@/server/support/Integrations/php';
import { Connections } from './Connections';
import { Placement } from './Placement';

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

function asStrings(value: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    if (isRecord(value) || Array.isArray(value)) {
        for (const [key, v] of Object.entries(value)) out[key] = v === null || v === undefined || v === false ? '' : v === true ? '1' : String(v);
    }
    return out;
}

export class ProjectData {
    static readonly KEY = 'App\\Support\\Projects\\ProjectData';

    static readonly COPYABLE = ['postgres', 'mysql', 'mariadb', 'mongodb'] as const;

    private static readonly TIMEOUT = 3600;

    /** The settings of the original that sourceEnv signs in with. */
    private static readonly SOURCE_SETTINGS: Record<string, string[]> = {
        postgres: ['POSTGRES_USER', 'POSTGRES_PASSWORD', 'POSTGRES_DB'],
        mysql: ['MYSQL_ROOT_PASSWORD', 'MYSQL_DATABASE'],
        mariadb: ['MARIADB_ROOT_PASSWORD', 'MARIADB_DATABASE'],
        mongodb: ['MONGO_USER', 'MONGO_PASSWORD'],
    };

    constructor(private readonly queueOverride: DaemonJobQueue | null = null) {}

    static make(): ProjectData {
        return app.make<ProjectData>(ProjectData.KEY, () => new ProjectData());
    }

    private get queue(): DaemonJobQueue {
        return this.queueOverride ?? DaemonJobQueue.make();
    }

    static copyable(node: ProjectNode): boolean {
        return (ProjectData.COPYABLE as readonly string[]).includes(String(node.template));
    }

    async refresh(environment: ProjectEnvironment, user: User): Promise<ProjectNode[]> {
        const asked: ProjectNode[] = [];
        for (const node of await environment.nodes().whereNotNull('origin_id').get()) {
            if (ProjectData.copyable(node) && node.data_state !== 'copying') {
                await this.start(node, user);
                asked.push(await node.refresh());
            }
        }
        await environment.forceFill({ refreshed_at: now() }).save();

        return asked;
    }

    async start(node: ProjectNode, user: User): Promise<void> {
        await transaction(async () => {
            const locked = await ProjectNode.query().lockForUpdate().find(node.id);
            if (locked === null || locked.data_state === 'copying') return;
            node.setRawAttributes(locked.getAttributes(), true);
            await this.startLocked(node, user);
        });
    }

    private async startLocked(node: ProjectNode, user: User): Promise<void> {
        const origin = await node.related<ProjectNode | null>('origin');
        const environment = await node.related<ProjectEnvironment | null>('environment');
        if (origin === null || !ProjectData.copyable(node) || origin.template !== node.template || (environment?.source_id ?? null) === null) {
            await node.forceFill({ data_state: null, data_error: null }).save();

            return;
        }

        const machine = await node.related<Machine>('machine');
        const originMachine = await origin.related<Machine>('machine');
        const project = await node.related<Project>('project');
        if ((await node.machineMoved()) || originMachine.workspace_id !== project.workspace_id) {
            await node.forceFill({ data_state: 'failed', data_error: 'One of the machines moved to another workspace.' }).save();

            return;
        }

        const wait = (why: string) => node.forceFill({ data_state: 'waiting', data_error: why }).save();

        const source = await Deploys.lastDeploy(originMachine, origin.name);
        const target = await Deploys.lastDeploy(machine, node.name);
        if (source === null) {
            await node.forceFill({ data_state: 'failed', data_error: `${origin.name} has no deploy to copy from.` }).save();

            return;
        }
        const sourceJob = ((source.command ?? {}) as Record<string, unknown>).job;
        const originEnv = sourceJob !== null && typeof sourceJob === 'object' ? (sourceJob as Record<string, unknown>).env : null;
        const references = await ProjectData.sourceReferences(origin, originMachine, originEnv !== null && typeof originEnv === 'object' ? (originEnv as Record<string, unknown>) : {});
        if (references.length > 0) {
            const error = `${references.join(', ')} on ${origin.name}${references.length > 1 ? ' point at secrets' : ' points at a secret'} in OpenBao, which ServerOS never reads, so it can’t sign in to copy the data. Copy it yourself, or give ${origin.name} plain values.`;
            await node.forceFill({ data_state: 'failed', data_error: mbSubstr(error, 0, 500) }).save();

            return;
        }
        if (target === null) {
            await wait(`Waiting for ${node.name} to finish deploying.`);

            return;
        }
        const container = Placement.containers(machine, node.name).find((service) => String(service.key ?? '').startsWith('docker:'));
        if (container === undefined) {
            await wait(`Waiting for ${machine.name} to report ${node.name}’s container.`);

            return;
        }
        const host = await this.reach(node, origin, machine, originMachine, project);
        if (host === null) {
            await wait('Waiting for both machines to join the project’s private network.');

            return;
        }
        const reason = await this.queue.unavailable(machine);
        if (reason !== null) {
            await wait(reason);

            return;
        }
        if (!DaemonJobQueue.canProjectData(machine)) {
            await node
                .forceFill({ data_state: 'failed', data_error: `${machine.name}’s daemon is too old to copy data. It updates itself, or run “sudo serverosd update” on the machine.` })
                .save();

            return;
        }

        const command = isRecord(source.command) ? source.command : {};
        const sourceSpec = isRecord(command.job) ? command.job : {};
        const sourceEnv = asStrings(sourceSpec.env);
        const port = sourceSpec.port === null || sourceSpec.port === undefined ? '' : String(sourceSpec.port);
        const key = String(container.key);

        let job: DaemonJob;
        try {
            job = await this.queue.queue(
                machine,
                user,
                'service_exec',
                {
                    type: 'service_exec',
                    service: key,
                    command: ProjectData.command(String(node.template)),
                    timeout_secs: ProjectData.TIMEOUT,
                    env: ProjectData.sourceEnv(String(node.template), sourceEnv, host, port),
                },
                key,
                ProjectData.TIMEOUT + 60,
            );
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            await node.forceFill({ data_state: 'failed', data_error: mbSubstr(e.message, 0, 500) }).save();

            return;
        }

        await node.forceFill({ data_state: 'copying', data_error: null, data_job_id: job.id }).save();
    }

    async deployFinished(job: DaemonJob): Promise<void> {
        const user = job.kind === 'deploy' && job.state === 'succeeded' && typeof job.service === 'string' ? await job.related<User | null>('user') : null;
        if (user === null) return;
        const nodes = await ProjectNode.query().where('machine_id', job.machine_id).where('name', job.service).where('data_state', 'waiting').get();
        for (const node of nodes) {
            await this.start(node, user);
        }
    }

    async jobFinished(job: DaemonJob): Promise<void> {
        if (job.kind !== 'service_exec') return;
        const node = await ProjectNode.query().where('data_job_id', job.id).first();
        if (node === null) return;

        const result = isRecord(job.result) ? job.result : {};
        const code = result.exit_code ?? null;
        if (job.state === 'succeeded' && intval(code) === 0) {
            await node.forceFill({ data_state: 'copied', data_error: null, data_at: now() }).save();

            return;
        }

        const machine = await node.related<Machine>('machine');
        const error = isRecord(job.error) ? job.error.message : null;
        const message =
            error !== null && error !== undefined
                ? String(error)
                : code !== null
                  ? `The copy stopped (exit code ${String(code)}). Its log on ${machine.name}’s page says why.`
                  : 'The copy didn’t finish.';
        await node.forceFill({ data_state: 'failed', data_error: mbSubstr(message, 0, 500) }).save();
    }

    async tick(at: Carbon): Promise<void> {
        for (const node of await ProjectNode.query().where('data_state', 'copying').get()) {
            const job = node.data_job_id !== null ? await DaemonJob.query().find(node.data_job_id) : null;
            if (job === null) {
                await node.forceFill({ data_state: 'failed', data_error: 'The copy’s job is gone. Copy the data again.' }).save();
            } else if (!['queued', 'running'].includes(job.state)) {
                await this.jobFinished(job);
            } else if (job.created_at?.lt(at.subSeconds(ProjectData.TIMEOUT + 15 * 60))) {
                await node.forceFill({ data_state: 'failed', data_error: `${node.name}’s machine didn’t report the copy finishing. Copy the data again.` }).save();
            }
        }

        for (const node of await ProjectNode.query()
            .where('data_state', 'waiting')
            .whereHas('environment', (q) => q.whereNull('removing_at'))
            .get()) {
            const owner = await ProjectData.ownerOf(await node.related<Project>('project'));
            if (owner !== null) await this.start(node, owner);
        }

        for (const environment of await ProjectEnvironment.query().whereNotNull('refresh').whereNotNull('source_id').whereNull('removing_at').get()) {
            const owner = await ProjectData.ownerOf(await environment.related<Project>('project'));
            if (owner !== null && environment.refreshDue(at)) {
                await this.refresh(environment, owner);
            }
        }
    }

    private static async ownerOf(project: Project): Promise<User | null> {
        const workspace = await project.related<Workspace>('workspace');
        return workspace.related<User | null>('owner');
    }

    private async reach(node: ProjectNode, origin: ProjectNode, machine: Machine, originMachine: Machine, project: Project): Promise<string | null> {
        if (node.machine_id === origin.machine_id && (Connections.TEMPLATES[String(origin.template)]?.bridge ?? false)) {
            return DaemonFacts.dockerBridge((originMachine.facts ?? {}) as never);
        }
        const provider = (await project.members().where('machine_id', origin.machine_id).first()) as ProjectMachine | null;
        const { ProjectNetwork } = await import('./ProjectNetwork');
        if (provider?.state !== 'up' || !(await ProjectNetwork.isUp(project, machine))) return null;

        return provider.setRelation('project', project).address();
    }

    static sourceEnv(template: string, env: Record<string, string>, host: string, port: string): Record<string, string> {
        const common = { SOURCE_HOST: host, SOURCE_PORT: port };

        switch (template) {
            case 'postgres':
                return {
                    ...common,
                    SOURCE_USER: env.POSTGRES_USER ?? 'postgres',
                    SOURCE_PASSWORD: env.POSTGRES_PASSWORD ?? '',
                    SOURCE_DB: env.POSTGRES_DB ?? 'postgres',
                };
            case 'mysql':
                return { ...common, SOURCE_PASSWORD: env.MYSQL_ROOT_PASSWORD ?? '', SOURCE_DB: env.MYSQL_DATABASE ?? '' };
            case 'mariadb':
                return { ...common, SOURCE_PASSWORD: env.MARIADB_ROOT_PASSWORD ?? '', SOURCE_DB: env.MARIADB_DATABASE ?? '' };
            case 'mongodb':
                return {
                    SOURCE_URI: `mongodb://${rawurlencode(env.MONGO_USER ?? 'admin')}:${rawurlencode(env.MONGO_PASSWORD ?? '')}@${host}:${port}/?authSource=admin`,
                };
            default:
                throw new RuntimeException(`${template} can’t be copied.`);
        }
    }

    /**
     * The settings the copy signs in to the original with that point at a secret in OpenBao.
     * The machine fetches those only for a deploy, and a service_exec would get the bao:// text.
     * With no OpenBao connected, bao:// is a plain value, as it is when deployed.
     */
    private static async sourceReferences(origin: ProjectNode, originMachine: Machine, env: Record<string, unknown>): Promise<string[]> {
        if (!(await SecretReferences.usedBy(await originMachine.related<Workspace>('workspace')))) return [];
        const read = ProjectData.SOURCE_SETTINGS[String(origin.template)] ?? [];

        return read.filter((name) => SecretReferences.isReference(env[name] ?? null));
    }

    static command(template: string): string {
        const dump = '/tmp/serveros-copy';

        switch (template) {
            case 'postgres':
                return [
                    'set -e',
                    `trap 'rm -f ${dump}.sql' EXIT`,
                    `PGPASSWORD="$SOURCE_PASSWORD" pg_dump -h "$SOURCE_HOST" -p "$SOURCE_PORT" -U "$SOURCE_USER" -d "$SOURCE_DB" --clean --if-exists --no-owner --no-privileges -f ${dump}.sql`,
                    `psql -v ON_ERROR_STOP=1 -q -o /dev/null -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f ${dump}.sql`,
                    'echo "Copied $SOURCE_DB."',
                ].join('\n');
            case 'mysql':
                return [
                    'set -e',
                    `trap 'rm -f ${dump}.sql' EXIT`,
                    `MYSQL_PWD="$SOURCE_PASSWORD" mysqldump -h "$SOURCE_HOST" -P "$SOURCE_PORT" -u root --single-transaction --no-tablespaces --routines --triggers "$SOURCE_DB" > ${dump}.sql`,
                    `MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -u root "$MYSQL_DATABASE" < ${dump}.sql`,
                    'echo "Copied $SOURCE_DB."',
                ].join('\n');
            case 'mariadb':
                return [
                    'set -e',
                    `trap 'rm -f ${dump}.sql' EXIT`,
                    `MYSQL_PWD="$SOURCE_PASSWORD" mariadb-dump --skip-ssl -h "$SOURCE_HOST" -P "$SOURCE_PORT" -u root --single-transaction --routines --triggers "$SOURCE_DB" > ${dump}.sql`,
                    `MYSQL_PWD="$MARIADB_ROOT_PASSWORD" mariadb --skip-ssl -u root "$MARIADB_DATABASE" < ${dump}.sql`,
                    'echo "Copied $SOURCE_DB."',
                ].join('\n');
            case 'mongodb':
                return [
                    'set -e',
                    'umask 077',
                    `trap 'rm -f ${dump}.archive ${dump}-source.yaml ${dump}-target.yaml' EXIT`,
                    // Logins go in files via the shell's own printf, never on a command line where ps shows them.
                    `printf "uri: %s\\n" "$SOURCE_URI" > ${dump}-source.yaml`,
                    `printf "uri: mongodb://%s:%s@127.0.0.1:27017/?authSource=admin\\n" "$MONGO_INITDB_ROOT_USERNAME" "$MONGO_INITDB_ROOT_PASSWORD" > ${dump}-target.yaml`,
                    `mongodump --config=${dump}-source.yaml --archive=${dump}.archive --quiet`,
                    `mongorestore --config=${dump}-target.yaml --archive=${dump}.archive --drop --quiet --nsExclude="admin.*" --nsExclude="config.*" --nsExclude="local.*"`,
                    'echo "Copied."',
                ].join('\n');
            default:
                throw new RuntimeException(`${template} can’t be copied.`);
        }
    }
}
