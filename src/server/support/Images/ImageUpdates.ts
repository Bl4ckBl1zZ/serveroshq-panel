/**
 * App\Support\Images\ImageUpdates (app/Support/Images/ImageUpdates.php): whether the
 * containers on a machine run the newest image their tag points at. The machine says which
 * image each runs and the registry digests Docker has for it; the registry says which image the
 * tag points at now. A container built on the machine, or pinned to one image, has nothing newer.
 *
 *   await ImageUpdates.make().check(machine)     // how many have a newer image
 *   await ImageUpdates.finished(job)             // the gateway, after an image_update job
 */
import { transaction } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { __ } from '@/server/laravel/translator';
import { ContainerImage } from '@/server/models/ContainerImage';
import type { ContainerRegistry } from '@/server/models/ContainerRegistry';
import { DaemonJob } from '@/server/models/DaemonJob';
import { ImageVulnerability } from '@/server/models/ImageVulnerability';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Vulnerability } from '@/server/models/Vulnerability';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { ImageDeploy } from '@/server/support/Deploys/ImageDeploy';
import { DockerHubApps } from '@/server/support/Integrations/DockerHub/DockerHubApps';
import { ImageReference } from './ImageReference';
import { RegistryClient } from './RegistryClient';

type Bag = Record<string, unknown>;

export interface InventoryContainer {
    key: string;
    name: string;
    image: string;
    image_id: string;
    digests: string[];
}

type Deployed = { app: string; reference: ImageReference; digest: string } | null;

/** mb_substr($s, 0, $n). */
const cut = (s: string, n: number): string => [...s].slice(0, n).join('');

export class ImageUpdates {
    static phpClass = 'App\\Support\\Images\\ImageUpdates';

    /** How long an image update may take: a big pull, then the container's checks. */
    static readonly UPDATE_TIMEOUT = 1500;

    constructor(private readonly registry: RegistryClient = RegistryClient.make()) {}

    static make(): ImageUpdates {
        return app.make<ImageUpdates>(ImageUpdates.phpClass, () => new ImageUpdates(RegistryClient.make()));
    }

    /** Machines due a check: connected, on a daemon that reports images. */
    static async due(): Promise<Machine[]> {
        const machines = await Machine.query()
            .whereNotNull('uid')
            .whereNull('disconnected_at')
            .whereNotNull('inventory')
            .where('last_seen_at', '>=', now().subWeek())
            .with('workspace')
            .get();

        return machines.filter((machine) => DaemonJobQueue.canManageImages(machine) && ImageUpdates.containers(machine).length > 0);
    }

    /** The containers in a machine's inventory that say which image they run. */
    static containers(machine: Machine): InventoryContainer[] {
        const out: InventoryContainer[] = [];
        const services = ((machine.inventory as Bag | null)?.services ?? []) as unknown;
        for (const service of Array.isArray(services) ? services : services !== null && typeof services === 'object' ? Object.values(services) : []) {
            if (service === null || typeof service !== 'object' || !String((service as Bag).key ?? '').startsWith('docker:')) continue;
            const s = service as Bag;
            const details = (s.details !== null && typeof s.details === 'object' ? s.details : {}) as Bag;
            if (typeof details.image_id !== 'string' || typeof details.image !== 'string' || typeof s.name !== 'string') continue;
            const digests = String(details.image_digests ?? '')
                .split(',')
                .map((d) => d.trim())
                .filter((d) => d !== '' && d !== '0');
            out.push({ key: String(s.key), name: s.name, image: details.image, image_id: details.image_id, digests });
        }
        return out;
    }

    /** Checks every container on the machine against its registry and records what it found. */
    async check(machine: Machine): Promise<number> {
        const containers = ImageUpdates.containers(machine);
        const workspace = (await machine.related<Workspace>('workspace'))!;
        const logins = new Map((await workspace.containerRegistries().get()).map((login) => [login.host, login]));

        // Asking the registries is the slow part, so it happens before anything is written.
        const deployed: Deployed[] = [];
        for (const container of containers) {
            deployed.push((await AppReleases.retired(machine, { name: container.name })) ? null : await ImageDeploy.ofContainer(machine, container.name));
        }
        const found: [string, string | null, string | null][] = [];
        for (const [i, container] of containers.entries()) found.push(await this.compare(container, logins, deployed[i]));

        return transaction(async () => {
            if (!(await Machine.query().whereKey(machine.id).lockForUpdate().exists())) return 0;

            const existing = new Map((await machine.containerImages().get()).map((row) => [row.container, row]));
            const at = now();
            let available = 0;

            for (const [i, container] of containers.entries()) {
                const row = existing.get(container.name) ?? new ContainerImage().forceFill({ machine_id: machine.id, container: container.name });
                const [state, remote, error] = found[i];

                const imageChanged = row.image_id !== container.image_id;
                await row
                    .fill({
                        service_key: container.key,
                        image: cut(deployed[i] === null ? container.image : deployed[i]!.reference.display(), 512),
                        image_id: container.image_id,
                        state,
                        remote_digest: remote ?? (state === 'unknown' ? row.remote_digest : null),
                        error: error === null ? null : cut(error, 300),
                        checked_at: at,
                        available_since:
                            state === 'available'
                                ? row.state === 'available' && !imageChanged
                                    ? row.available_since
                                    : at
                                : state === 'unknown' && !imageChanged
                                  ? row.available_since
                                  : null,
                        scanned_at: imageChanged ? null : row.scanned_at,
                    })
                    .save();
                available += state === 'available' ? 1 : 0;
            }

            // Containers that are gone, and findings for images nothing runs any more.
            const names = containers.map((c) => c.name);
            await machine
                .containerImages()
                .whereNotIn('container', names.length === 0 ? [''] : names)
                .delete();
            const ids = [...new Set(containers.map((c) => c.image_id))];
            await ImageVulnerability.query()
                .where('machine_id', machine.id)
                .whereNull('resolved_at')
                .whereNotIn('image_id', ids.length === 0 ? [''] : ids)
                .update({ resolved_at: at, updated_at: at });

            return available;
        });
    }

    /** [state, the registry's digest, why it couldn't say]. */
    private async compare(container: InventoryContainer, logins: Map<string, ContainerRegistry>, deployed: Deployed = null): Promise<[string, string | null, string | null]> {
        if (deployed !== null) {
            let remote: string;
            try {
                remote = await this.registry.digest(deployed.reference, logins.get(deployed.reference.registry) ?? null);
            } catch (e) {
                if (e instanceof RuntimeException || isRuntime(e)) return ['unknown', null, (e as Error).message];
                throw e;
            }
            return [remote === deployed.digest ? 'current' : 'available', remote, null];
        }
        const reference = ImageReference.parse(container.image);
        if (reference === null) return ['local', null, null];
        const local = reference.digestsIn(container.digests);
        // Built on the machine, or never pulled from this registry.
        if (local.length === 0) return ['local', null, null];

        let remote: string;
        try {
            remote = await this.registry.digest(reference, logins.get(reference.registry) ?? null);
        } catch (e) {
            if (e instanceof RuntimeException || isRuntime(e)) return ['unknown', null, (e as Error).message];
            throw e;
        }

        return [local.includes(remote) ? 'current' : 'available', remote, null];
    }

    static async unavailable(machine: Machine): Promise<string | null> {
        if (!DaemonJobQueue.canManageImages(machine)) {
            return __('Its ServerOS daemon is too old to update container images. Update it from the machine’s page first.');
        }
        return DaemonJobQueue.make().unavailable(machine);
    }

    /** Pulls the container's image again and recreates it on the newer one. Throws RuntimeException. */
    async update(image: ContainerImage, user: User): Promise<DaemonJob> {
        const machine = (await image.related<Machine>('machine'))!;
        // An app deployed from an image goes onto the newer one with a deploy, as a new version.
        const deployed = await ImageDeploy.ofContainer(machine, image.container);
        if (deployed !== null) {
            return DockerHubApps.make().update(machine, deployed.app, user);
        }
        const reason = await ImageUpdates.unavailable(machine);
        if (reason !== null) throw new RuntimeException(reason);

        return DaemonJobQueue.make().queue(machine, user, 'image_update', { type: 'image_update', service: image.service_key }, image.service_key, ImageUpdates.UPDATE_TIMEOUT);
    }

    /** The update job running for a container, if there is one. */
    static async updating(image: ContainerImage): Promise<DaemonJob | null> {
        const release = AppReleases.parse(image.container);

        return DaemonJob.query()
            .where('machine_id', image.machine_id)
            .whereIn('state', ['queued', 'running'])
            .where((query) => {
                query.where((q) => q.where('kind', 'image_update').where('service', image.service_key));
                if (release !== null) query.orWhere((q) => q.where('kind', 'deploy').where('service', release.app ?? ''));
            })
            .latest()
            .first();
    }

    /** After an update: the container runs the image it pulled, which is the newest there is, under its new key. */
    static async finished(job: DaemonJob): Promise<void> {
        const result = (job.result !== null && typeof job.result === 'object' && !Array.isArray(job.result) ? job.result : {}) as Bag;
        const row = await ContainerImage.query().where('machine_id', job.machine_id).where('service_key', job.service).first();
        if (row === null || job.state !== 'succeeded') return;
        const imageId = typeof result.image_id === 'string' ? result.image_id : row.image_id;
        await row
            .forceFill({
                service_key: typeof result.service === 'string' ? result.service : row.service_key,
                image_id: imageId,
                state: 'current',
                available_since: null,
                error: null,
                scanned_at: imageId === row.image_id ? row.scanned_at : null,
            })
            .save();
    }

    /** The workspace's containers for the Updates page: newer images first. */
    static async present(machines: Machine[]): Promise<Bag[]> {
        const ids = machines.map((m) => m.id);
        const rows = await ContainerImage.query().whereIn('machine_id', ids).orderBy('container').get();
        const vulns = new Map<string, ImageVulnerability[]>();
        for (const v of await ImageVulnerability.query().whereIn('machine_id', ids).whereNull('resolved_at').with('vulnerability').get()) {
            const key = `${v.machine_id}|${v.image_id}`;
            if (!vulns.has(key)) vulns.set(key, []);
            vulns.get(key)!.push(v);
        }
        const updating = new Map<string, DaemonJob>();
        for (const job of await DaemonJob.query()
            .whereIn('machine_id', ids)
            .whereIn('kind', ['image_update', 'deploy'])
            .whereIn('state', ['queued', 'running'])
            .select('id', 'machine_id', 'service', 'kind')
            .get()) {
            updating.set(`${job.machine_id}|${job.kind === 'deploy' ? 'app:' : ''}${job.service}`, job);
        }
        const byId = new Map(machines.map((m) => [m.id, m]));
        const order: Record<string, number> = { available: 0, unknown: 1, current: 2, local: 3 };

        const out = rows.map((row) => {
            const found = vulns.get(`${row.machine_id}|${row.image_id}`) ?? [];
            const severities = found.map((v) => (v.getRelation('vulnerability') as Vulnerability).severity);
            const release = AppReleases.parse(row.container);
            const job = updating.get(`${row.machine_id}|${row.service_key}`) ?? (release === null ? undefined : updating.get(`${row.machine_id}|app:${release.app}`));

            return {
                id: row.id,
                machineId: row.machine_id,
                machine: byId.get(row.machine_id)?.name ?? null,
                container: row.container,
                service: row.service_key,
                image: row.image,
                state: row.state,
                error: row.error,
                checkedAt: row.checked_at?.toIso8601String() ?? null,
                availableSince: row.available_since?.toIso8601String() ?? null,
                scannedAt: row.scanned_at?.toIso8601String() ?? null,
                updateJob: job?.id ?? null,
                vulnerabilities: {
                    total: found.length,
                    critical: severities.filter((s) => s === 'critical').length,
                    high: severities.filter((s) => s === 'high').length,
                    exploited: found.filter((v) => (v.getRelation('vulnerability') as Vulnerability).exploited).length,
                },
            };
        });

        // sortBy([state order, has findings first, container]): PHP's <=> on the arrays.
        return out.sort(
            (a, b) =>
                (order[a.state] ?? 9) - (order[b.state] ?? 9) ||
                (a.vulnerabilities.total > 0 ? 0 : 1) - (b.vulnerabilities.total > 0 ? 0 : 1) ||
                (a.container < b.container ? -1 : a.container > b.container ? 1 : 0),
        );
    }
}

/** PHP's RuntimeException covers the registry client's own errors. */
function isRuntime(e: unknown): boolean {
    return e instanceof Error && (e.name === 'RuntimeException' || e.constructor.name === 'RuntimeException');
}
