/**
 * App\Support\Images\ImageScanner (app/Support/Images/ImageScanner.php): known vulnerabilities
 * in the images containers run. The machine reads each image's OS release and installed
 * packages; OSV says which known vulnerabilities affect those versions. Only ones the image's own
 * distribution has fixed are kept. In two halves, a run apart: `queue` asks machines for the
 * packages, `process` looks up whatever's come back.
 */
import { sql } from 'kysely';
import { transaction } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { ContainerImage } from '@/server/models/ContainerImage';
import { DaemonJob } from '@/server/models/DaemonJob';
import { ImageVulnerability } from '@/server/models/ImageVulnerability';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Vulnerability } from '@/server/models/Vulnerability';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { Ecosystems } from '@/server/support/Security/Ecosystems';
import { Feeds, type OsvQuery } from '@/server/support/Security/Feeds';
import { Vulnerabilities } from '@/server/support/Security/Vulnerabilities';

type Bag = Record<string, unknown>;

interface ImageFinding {
    vulnerability_id: number;
    source: string;
    installed: string;
    fixed_in: string;
}

const PER_MACHINE = 4;

/** mb_substr($s, 0, $n). */
const cut = (s: string, n: number): string => [...s].slice(0, n).join('');

const groupBy = <T, K>(items: T[], key: (item: T) => K): Map<K, T[]> => {
    const out = new Map<K, T[]>();
    for (const item of items) {
        const k = key(item);
        if (!out.has(k)) out.set(k, []);
        out.get(k)!.push(item);
    }
    return out;
};

export class ImageScanner {
    static phpClass = 'App\\Support\\Images\\ImageScanner';
    static readonly RESCAN_HOURS = 12;

    constructor(private readonly feeds: Feeds = Feeds.make()) {}

    static make(): ImageScanner {
        return app.make<ImageScanner>(ImageScanner.phpClass, () => new ImageScanner(Feeds.make()));
    }

    /** Asks machines for the packages of images not read lately. Returns how many it asked about. */
    async queue(machines = 50): Promise<number> {
        const rows = await ContainerImage.query()
            .whereNotNull('image_id')
            .whereNull('scan_job_id')
            .where((q) => q.whereNull('scanned_at').orWhere('scanned_at', '<', now().subHours(ImageScanner.RESCAN_HOURS)))
            .with('machine.workspace')
            .orderBy(sql`scanned_at is not null`)
            .orderBy('scanned_at')
            .get();
        const due = [...groupBy(rows, (row) => row.machine_id).values()].slice(0, machines);

        const queue = DaemonJobQueue.make();
        let asked = 0;
        for (const group of due) {
            const machine = (group[0]?.getRelation('machine') as Machine | null | undefined) ?? null;
            const workspace = (machine?.getRelation('workspace') as Workspace | null | undefined) ?? null;
            const owner = workspace === null ? null : await workspace.owner();
            if (machine === null || owner === null || owner === undefined || !DaemonJobQueue.canManageImages(machine) || (await queue.unavailable(machine)) !== null) continue;
            for (const [imageId, same] of [...groupBy(group, (row) => String(row.image_id)).entries()].slice(0, PER_MACHINE)) {
                let job: DaemonJob;
                try {
                    job = await queue.queue(machine, owner as User, 'image_packages', { type: 'image_packages', image: imageId }, null, 120);
                } catch (e) {
                    if (e instanceof Error && e.name === 'RuntimeException') continue;
                    throw e;
                }
                await ContainerImage.query()
                    .whereKey(same.map((row) => row.id))
                    .update({ scan_job_id: job.id });
                asked++;
            }
        }

        return asked;
    }

    /** Looks up the packages machines have sent back. Returns how many new findings there were. */
    async process(limit = 40): Promise<number> {
        const pending = groupBy(await ContainerImage.query().whereNotNull('scan_job_id').get(), (row) => String(row.scan_job_id));
        if (pending.size === 0) return 0;
        const jobs = new Map((await DaemonJob.query().whereIn('id', [...pending.keys()]).get()).map((job) => [String(job.id), job]));

        let found = 0;
        let done = 0;
        for (const [jobId, rows] of pending) {
            const job = jobs.get(jobId) ?? null;
            const first = rows[0];
            if (first === undefined) continue;
            const ids = rows.map((row) => row.id);
            // Never answered: ask again next time.
            if (job === null || (job.isStale() && ['queued', 'running'].includes(job.state))) {
                await ContainerImage.query().whereKey(ids).update({ scan_job_id: null });
                continue;
            }
            if (['queued', 'running'].includes(job.state) || done >= limit) continue;
            if (job.state === 'succeeded' && job.result !== null && typeof job.result === 'object') {
                found += await this.match(first.machine_id, String(first.image_id ?? ''), String(first.image ?? ''), job.result as Bag);
            }
            await ContainerImage.query().whereKey(ids).update({ scan_job_id: null, scanned_at: now() });
            done++;
        }

        return found;
    }

    /** One image's packages against OSV, replacing its findings. */
    async match(machineId: number, imageId: string, image: string, result: Bag): Promise<number> {
        const os = (result.os !== null && typeof result.os === 'object' ? result.os : {}) as Bag;
        const ecosystem = Ecosystems.forRelease(String(os.id ?? ''), String(os.version_id ?? ''));
        const packages = Array.isArray(result.packages) ? result.packages : result.packages !== null && typeof result.packages === 'object' ? Object.values(result.packages) : [];
        if (ecosystem === null || packages.length === 0) return this.replace(machineId, imageId, image, new Map());

        // Source packages and their versions: binaries built from one source share its entries.
        const queries = new Map<string, OsvQuery>();
        for (const pkg of packages) {
            const p = (pkg !== null && typeof pkg === 'object' ? pkg : null) as Bag | null;
            const source = p === null ? null : (p.source ?? p.name ?? null);
            const version = p === null ? null : (p.source_version ?? p.version ?? null);
            if (typeof source !== 'string' || typeof version !== 'string' || !/^[a-z0-9][a-z0-9+._-]*$/i.test(source) || /^(linux|kernel)(-|$)/.test(source)) continue;
            queries.set(`${source}\0${version}`, { ecosystem, name: source, version });
        }
        const list = [...queries.values()];
        const affecting = await this.feeds.osvAffecting(list);
        const entries = await this.feeds.osvEntries([...new Set(affecting.flat())]);

        const findings = new Map<string, ImageFinding>();
        for (const [i, query] of list.entries()) {
            for (const osvId of affecting[i] ?? []) {
                for (const entry of entries[osvId] ?? []) {
                    const fixed = ((entry.fixed ?? {}) as Record<string, unknown>)[`${ecosystem}|${query.name}`] ?? null;
                    // Not fixed in the distribution yet: nothing a newer image would change.
                    if (typeof fixed !== 'string') continue;
                    const vulnerability = await Vulnerabilities.record(entry);
                    findings.set(`${vulnerability.id}|${query.name}`, { vulnerability_id: vulnerability.id, source: query.name, installed: query.version, fixed_in: fixed });
                }
            }
        }

        return this.replace(machineId, imageId, image, findings);
    }

    private async replace(machineId: number, imageId: string, image: string, findings: Map<string, ImageFinding>): Promise<number> {
        const at = now();
        let added = 0;
        await transaction(async () => {
            const existing = new Map(
                (await ImageVulnerability.query().where('machine_id', machineId).where('image_id', imageId).get()).map((f) => [`${f.vulnerability_id}|${f.source}`, f]),
            );
            const keep: number[] = [];
            for (const [key, finding] of findings) {
                const values = { image: cut(image, 512), installed: cut(finding.installed, 128), fixed_in: cut(finding.fixed_in, 128), resolved_at: null };
                const row = existing.get(key);
                if (row !== undefined) {
                    await row.fill(values).save();
                    keep.push(row.id);
                    continue;
                }
                const created = await ImageVulnerability.query().create({
                    machine_id: machineId,
                    image_id: imageId,
                    vulnerability_id: finding.vulnerability_id,
                    source: finding.source,
                    detected_at: at,
                    ...values,
                });
                keep.push(created.id);
                added++;
            }
            await ImageVulnerability.query()
                .where('machine_id', machineId)
                .where('image_id', imageId)
                .whereNull('resolved_at')
                .whereNotIn('id', keep.length === 0 ? [0] : keep)
                .update({ resolved_at: at, updated_at: at });
        });

        return added;
    }

    /** A machine's open findings for one image, worst first. */
    static async findings(machine: Machine, imageId: string): Promise<Bag[]> {
        const rows = await ImageVulnerability.query().where('machine_id', machine.id).where('image_id', imageId).whereNull('resolved_at').with('vulnerability').get();
        const v = (f: ImageVulnerability) => f.getRelation('vulnerability') as Vulnerability;

        return rows
            .sort((a, b) => v(a).rank() - v(b).rank() || (v(a).cve < v(b).cve ? -1 : v(a).cve > v(b).cve ? 1 : 0))
            .map((f) => ({
                cve: v(f).cve,
                title: v(f).title,
                severity: v(f).severity,
                severityLabel: v(f).severityLabel(),
                exploited: v(f).exploited,
                epss: v(f).epss,
                url: v(f).url(),
                package: f.source,
                installed: f.installed,
                fixedIn: f.fixed_in,
            }));
    }
}
