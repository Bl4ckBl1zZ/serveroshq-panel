/**
 * App\Support\Deploys\AppDomainChange (app/Support/Deploys/AppDomainChange.php): an app's
 * domains changed in place. Its last deploy is sent again with new domains and nothing else
 * changed (image, settings, files, volumes, limits), so it never has to be set up again.
 * Shared by the service page and the set_app_domain tool.
 */
import { app } from '@/server/laravel/container';
import { ValidationException } from '@/server/laravel/validation';
import { DaemonJob } from '@/server/models/DaemonJob';
import { DeploySource } from '@/server/models/DeploySource';
import type { Machine } from '@/server/models/Machine';
import { DeploySourcePacker } from '@/server/support/DeploySources/DeploySourcePacker';
import { AppDeploys } from './AppDeploys';
import { AppReleases } from './AppReleases';
import { DeployRequest } from './DeployRequest';
import { blank, filled, isRecord, pregMatch, pregReplace } from './php';

type Bag = Record<string, unknown>;

export class AppDomainChange {
    static readonly KEY = 'App\\Support\\Deploys\\AppDomainChange';
    static readonly MAX_OTHER_DOMAINS = 20;

    constructor(private readonly packer: DeploySourcePacker) {}

    static make(): AppDomainChange {
        return app.make<AppDomainChange>(AppDomainChange.KEY, () => new AppDomainChange(DeploySourcePacker.make()));
    }

    /** Whether the app can be sent again as it is: an image or a Git repository can always be fetched again, an upload only while it's kept. */
    static async possible(job: Bag, workspaceId: number): Promise<boolean> {
        return !AppDomainChange.needsSource(job) || (await AppDomainChange.source(job, workspaceId)) !== null;
    }

    /**
     * The job that serves the app at its new domains, and which settings had the old domain
     * swapped for the new one. $others are more domains it also answers on; null keeps the ones
     * it has.
     */
    async job(machine: Machine, last: DaemonJob, domain: string, wildcard: boolean | null, others: unknown[] | null, moveSettings: boolean): Promise<{ job: Bag; domains: string[]; moved: string[] }> {
        const job: Bag = { ...(((last.command as Bag).job as Bag | undefined) ?? {}) };
        const service = String(last.service);
        const old = toList(job.domains).filter((d): d is string => typeof d === 'string');
        const oldPlain = DeployRequest.plainDomains(old);
        const oldMain = oldPlain[0] ?? null;
        domain = domain.toLowerCase();

        wildcard ??= DeployRequest.isWildcard(old);
        const clean = AppDomainChange.others(others ?? oldPlain.slice(1), domain);
        const domains = [...DeployRequest.domains(domain, wildcard), ...clean];
        if (old.length === domains.length && old.every((d, i) => d === domains[i])) {
            throw ValidationException.withMessages({ domain: ['It’s already on that domain.'] });
        }

        DeployRequest.assertWildcard(machine, domain, wildcard);
        await DeployRequest.assertDomainsFree(machine, { [domain]: 'domain', ...Object.fromEntries(clean.map((d) => [d, 'others'])) }, service);

        let source: DeploySource | null = null;
        if (AppDomainChange.needsSource(job)) {
            source = await AppDomainChange.source(job, machine.workspace_id);
            if (source === null) {
                throw ValidationException.withMessages({ domain: ['The uploaded code for this app has been cleared. Upload it again as a new version, then change the domain.'] });
            }
        }

        // Only the main domain moves: the others stay what they were.
        let moved: string[] = [];
        if (moveSettings && oldMain !== null && oldMain !== domain) {
            const { AppVersionController } = await import('@/server/http/controllers/AppVersionController');
            moved = AppVersionController.mentions(last);
            const pattern = DeployRequest.hostPattern(oldMain);
            const swap = (value: unknown): unknown => (typeof value === 'string' ? pregReplace(pattern, domain, value) : value);
            job.env = mapValues(job.env ?? [], swap);
            // An image app's only file is FROM <image>@<digest>: the image stays where it is,
            // whatever host its registry is on.
            if (!AppDeploys.isImage(job)) job.files = mapValues(job.files ?? [], swap);
        }

        job.domains = domains;
        if (source !== null) job.commit = await this.packer.recommit(source, oldMain === domain ? 'Changed domains' : 'Moved to ' + domain);

        return { job, domains, moved };
    }

    /**
     * The deploy a domain change sends again: the version that's live, so a rolled-back app
     * stays on the version it was rolled back to. The newest app deploy when the live one isn't
     * known.
     */
    static async liveDeployOf(machine: Machine, service: string): Promise<DaemonJob | null> {
        const live = (await AppReleases.live(machine))[service] ?? null;
        const isLive = (job: DaemonJob): boolean =>
            filled(live) &&
            String(((job.command as Bag).job as Bag).commit ?? '')
                .toLowerCase()
                .startsWith(String(live).toLowerCase());

        let newest: DaemonJob | null = null;
        for await (const job of DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', service).where('state', 'succeeded').latest().orderByDesc('id').lazy(5)) {
            if (!AppDeploys.isApp((job.command as Bag | null)?.job ?? null)) continue;
            if (isLive(job)) return job;
            newest ??= job;
        }
        return newest;
    }

    private static others(others: unknown[], main: string): string[] {
        const clean: string[] = [];
        for (const given of others) {
            const other = DeployRequest.bareDomain(given);
            if (typeof other !== 'string' || other === '' || other === main) continue;
            if (Buffer.byteLength(other) > 253 || !pregMatch(DeployRequest.DOMAIN_PATTERN, other)) {
                throw ValidationException.withMessages({ others: [`${other} isn’t a domain. Enter one like www.example.com.`] });
            }
            if (!clean.includes(other)) clean.push(other);
        }
        if (clean.length > AppDomainChange.MAX_OTHER_DOMAINS) {
            throw ValidationException.withMessages({ others: [`An app can have up to ${AppDomainChange.MAX_OTHER_DOMAINS} other domains.`] });
        }

        return clean;
    }

    private static needsSource(job: Bag): boolean {
        if (AppDeploys.isImage(job)) return false;
        const repo = job.repo ?? null;

        return blank(repo) || String(repo).includes('/api/deploy-sources/');
    }

    private static async source(job: Bag, workspaceId: number): Promise<DeploySource | null> {
        const source = await DeploySource.fromRepoUrl(typeof job.repo === 'string' ? job.repo : null);

        return source !== null && source.workspace_id === workspaceId && source.usable() ? source : null;
    }
}

function toList(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    return isRecord(value) ? Object.values(value) : [];
}

/** array_map over a decoded PHP array, keeping its keys (a list stays a list). */
function mapValues(value: unknown, fn: (v: unknown) => unknown): unknown {
    if (Array.isArray(value)) return value.map(fn);
    if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fn(v)]));

    return value;
}
