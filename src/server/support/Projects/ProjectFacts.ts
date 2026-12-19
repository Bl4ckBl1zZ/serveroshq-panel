/**
 * App\Support\Projects\ProjectFacts (app/Support/Projects/ProjectFacts.php): what the projects
 * list and a project's page show of each node (its state, framework, image, domain, port and who
 * deployed it last), an environment's summary, and kindOf(), which template or kind of app a
 * deploy made (the machine readme reads that too).
 */
import { createHash } from 'node:crypto';
import { phpJsonEncode } from '@/server/http/inertia';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { isNumeric } from './ProjectLinks';
import { Placement } from './Placement';
import type { ServiceTemplate } from '@/server/support/ServiceTemplates/ServiceTemplate';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';

const sha1 = (s: string) => createHash('sha1').update(s, 'utf8').digest('hex');

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** json_encode() of a PHP array: an empty one is `[]`. */
function encodeFiles(files: Record<string, string>): string {
    return Object.keys(files).length === 0 ? '[]' : phpJsonEncode(files);
}

export interface NodeFacts {
    service: string | null;
    state: string;
    running: string | null;
    failed: boolean;
    kind: { slug: string; name: string } | null;
    image: string | null;
    icon: string | null;
    domain: string | null;
    port: number | null;
    by: { name: string; avatar: string | null } | null;
    at: string | null;
}

export interface EnvironmentSummary {
    state: string | null;
    app: number | null;
    kind: { slug: string; name: string } | null;
    image: string | null;
    icon: string | null;
    machine: { id: number; name: string; provider: string | null } | null;
    domain: string | null;
    by: { name: string; avatar: string | null } | null;
    at: string | null;
    stack: { name: string; kind: string; template: string | null; label: string | null; image: string | null; icon: string | null }[];
}

/** PHP's sortBy on [a, b] keys (ascending, stable). */
function sortByPair<T>(items: T[], key: (item: T) => [number, number]): T[] {
    return items
        .map((item, i) => ({ item, k: key(item), i }))
        .sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.i - b.i)
        .map(({ item }) => item);
}

export class ProjectFacts {
    static readonly ORDER = ['down', 'deploying', 'pending', 'stopped', 'live'];

    private serviceCommitsCache: Record<string, string> | null = null;

    private appDockerfilesCache: Record<string, ServiceTemplate[]> | null = null;

    constructor(private readonly catalog: ServiceTemplateCatalog = ServiceTemplateCatalog.make()) {}

    async nodes(nodes: ProjectNode[]): Promise<Record<number, NodeFacts>> {
        const jobs = await this.deploys(nodes);
        const facts: Record<number, NodeFacts> = {};
        for (const node of nodes) {
            facts[node.id] = await this.node(node, jobs[`${node.machine_id}/${node.name}`] ?? []);
        }

        return facts;
    }

    async summary(nodes: ProjectNode[], facts: Record<number, NodeFacts>): Promise<EnvironmentSummary> {
        const main = sortByPair(nodes, (node) => [node.isApp() ? 0 : 1, node.id])[0] ?? null;
        const rest = main === null ? [] : sortByPair(nodes.filter((node) => node.id !== main.id), (node) => [node.isApp() ? 1 : 0, node.id]);

        const states: string[] = [];
        let latest: NodeFacts | null = null;
        for (const node of main === null ? [] : [main, ...rest]) {
            const fact = facts[node.id] ?? null;
            states.push(fact?.state ?? 'pending');
            if (fact !== null && fact.at !== null && (latest === null || fact.at > (latest.at ?? ''))) {
                latest = fact;
            }
        }
        const fact = main === null ? null : (facts[main.id] ?? null);
        const stack = rest.map((node) => ({
            name: node.name,
            kind: node.kind,
            template: node.template ?? facts[node.id]?.kind?.slug ?? null,
            label: facts[node.id]?.kind?.name ?? null,
            image: facts[node.id]?.image ?? null,
            icon: facts[node.id]?.icon ?? null,
        }));
        const machine = main === null ? null : await main.related<Machine>('machine');

        return {
            state: states.length === 0 ? null : (ProjectFacts.ORDER.find((state) => states.includes(state)) ?? null),
            app: main?.id ?? null,
            kind: fact?.kind ?? null,
            image: fact?.image ?? null,
            icon: fact?.icon ?? null,
            machine: main === null || machine === null ? null : { id: main.machine_id, name: machine.name, provider: machine.provider || null },
            domain: fact?.domain ?? null,
            by: latest?.by ?? null,
            at: latest?.at ?? null,
            stack,
        };
    }

    kindOf(deploy: DaemonJob | null): { slug: string; name: string } | null {
        const job = (deploy?.command as Record<string, unknown> | null | undefined)?.job ?? null;
        if (!isRecord(job) && !Array.isArray(job)) return null;
        const spec = (isRecord(job) ? job : {}) as Record<string, unknown>;

        const commit = spec.commit;
        const slug = this.serviceCommits()[commit === null || commit === undefined ? '' : String(commit)] ?? null;
        if (slug !== null) {
            const template = this.catalog.find(slug);
            return template === null ? null : { slug: template.slug, name: template.name };
        }

        const files = isRecord(spec.files) ? spec.files : {};
        const dockerfile = files['.serveros/Dockerfile'] ?? null;
        if (typeof dockerfile !== 'string') return null;
        const env = Object.keys(isRecord(spec.env) ? spec.env : Array.isArray(spec.env) ? { ...spec.env } : spec.env === undefined || spec.env === null ? {} : { 0: spec.env });
        let best: ServiceTemplate | null = null;
        let score = -1;
        for (const template of this.appDockerfiles()[sha1(ProjectFacts.normalise(dockerfile))] ?? []) {
            const keys = template.env.map((field) => field.key);
            if (keys.some((key) => !env.includes(key))) continue;
            if (keys.length > score || (keys.length === score && template.slug === 'node')) {
                [best, score] = [template, keys.length];
            }
        }

        return best === null ? null : { slug: best.slug, name: best.name };
    }

    /** @param jobs newest first */
    private async node(node: ProjectNode, jobs: DaemonJob[]): Promise<NodeFacts> {
        const machine = await node.related<Machine>('machine');
        const containers = Placement.containers(machine, node.name);
        const running = containers.length === 0 ? null : containers.some((c) => (c.status ?? null) === 'running') ? 'running' : 'stopped';
        const latest = jobs[0] ?? null;
        const jobOf = (job: DaemonJob | null) => (isRecord(job?.command) ? (job.command as Record<string, unknown>).job : null) ?? null;
        const spec =
            jobs.filter((job) => ['queued', 'running', 'succeeded'].includes(job.state)).find((job) => AppDeploys.isApp(jobOf(job))) ??
            jobs.find((job) => job.state === 'succeeded') ??
            jobs[0] ??
            null;
        const failed = running === null && latest?.state === 'failed';
        const job = isRecord(jobOf(spec)) ? (jobOf(spec) as Record<string, unknown>) : {};
        const env = isRecord(job.env) ? job.env : {};
        const port = job.port ?? env.PORT ?? null;
        // A Compose worker can precede the web container in the inventory.
        const live = jobOf(jobs.find((job) => job.state === 'succeeded') ?? null);
        const web = containers.length > 1 ? Placement.composeWeb(containers, node.name, live) : undefined;
        const container = web ?? containers[0];
        const source = container ?? (node.isApp() && AppDeploys.isApp(job) ? { key: `app:${node.name}` } : null);
        const image = (web ? [web] : containers)
            .map((c) => (isRecord(c.details) ? c.details.image : null) ?? null)
            .find((value) => typeof value === 'string' && value !== '');
        const rawDomains = job.domains;
        const domains = DeployRequest.plainDomains(Array.isArray(rawDomains) ? rawDomains : isRecord(rawDomains) ? Object.values(rawDomains) : rawDomains === undefined || rawDomains === null ? [] : [rawDomains]);
        const template = node.template !== null ? this.catalog.find(node.template) : null;
        const user = latest === null ? null : await latest.related<User | null>('user');

        let state = 'pending';
        if (['queued', 'running'].includes(String(latest?.state))) state = 'deploying';
        else if (running === 'running') state = 'live';
        else if (running === 'stopped') state = 'stopped';
        else if (failed) state = 'down';

        return {
            state,
            running,
            failed,
            kind: template !== null ? { slug: template.slug, name: template.name } : this.kindOf(spec),
            service: typeof container?.key === 'string' ? container.key : null,
            icon: source ? ServiceLabels.iconUrl(machine, source) : null,
            image: typeof image === 'string' ? image : null,
            domain: typeof domains[0] === 'string' ? domains[0] : null,
            port: isNumeric(port) ? Math.trunc(Number(port)) : null,
            by: user === null ? null : { name: user.name, avatar: user.avatar },
            at: latest?.created_at?.toIso8601String() ?? null,
        };
    }

    private async deploys(nodes: ProjectNode[]): Promise<Record<string, DaemonJob[]>> {
        if (nodes.length === 0) return {};

        const found: Record<string, DaemonJob[]> = {};
        const jobs = await DaemonJob.query()
            .with('user')
            .where('kind', 'deploy')
            .whereIn('machine_id', [...new Set(nodes.map((node) => node.machine_id))])
            .whereIn('service', [...new Set(nodes.map((node) => node.name))])
            .whereNotIn('state', ['refused', 'cancelled'])
            .latest()
            .limit(1000)
            .get();
        for (const job of jobs) {
            const key = `${job.machine_id}/${job.service}`;
            if ((found[key] ?? []).length < 20) (found[key] ??= []).push(job);
        }

        return found;
    }

    private serviceCommits(): Record<string, string> {
        if (this.serviceCommitsCache !== null) return this.serviceCommitsCache;
        const found: Record<string, string> = {};
        for (const template of this.catalog.all().values()) {
            if (template.isApp()) continue;
            found[sha1(`${template.slug}\n${encodeFiles(template.files)}`)] = template.slug;
        }

        return (this.serviceCommitsCache = found);
    }

    private appDockerfiles(): Record<string, ServiceTemplate[]> {
        if (this.appDockerfilesCache !== null) return this.appDockerfilesCache;
        const found: Record<string, ServiceTemplate[]> = {};
        for (const template of this.catalog.all().values()) {
            const file = template.files['.serveros/Dockerfile'] ?? null;
            if (template.isApp() && typeof file === 'string') (found[sha1(ProjectFacts.normalise(file))] ??= []).push(template);
        }

        return (this.appDockerfilesCache = found);
    }

    private static normalise(file: string): string {
        return file.replace(/serversideup\/php:\d+\.\d+-/g, 'serversideup/php:-');
    }
}
