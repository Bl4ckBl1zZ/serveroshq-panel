/** tests/Feature/ContainerImagesTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, travel, type AssertableInertia } from '@tests/harness';
import { artisan } from '@/server/console/kernel';
import { Http, type Request as ClientRequest } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { ContainerImage } from '@/server/models/ContainerImage';
import { DaemonJob } from '@/server/models/DaemonJob';
import { ImageVulnerability } from '@/server/models/ImageVulnerability';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Vulnerability } from '@/server/models/Vulnerability';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { ImageReference } from '@/server/support/Images/ImageReference';
import { ImageScanner } from '@/server/support/Images/ImageScanner';
import { ImageUpdates } from '@/server/support/Images/ImageUpdates';
import { HostResolver } from '@/server/support/Monitors/HostResolver';

type Bag = Record<string, unknown>;

const NEW_PG = 'sha256:' + '1'.repeat(64);
const OLD_PG = 'sha256:' + '2'.repeat(64);
const NGINX = 'sha256:' + '3'.repeat(64);

beforeEach(async () => {
    await Cache.flush();
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(host: string): Promise<string[]> {
                return host === 'registry.internal' ? ['10.0.0.5'] : ['93.184.215.14'];
            }
        })(),
    );
});

/** A registry that wants a token, like Docker Hub: postgres:16 has moved on, nginx hasn't. */
function fakeRegistries(): void {
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        'auth.docker.io/token*': Http.response({ token: 'pull-token' }),
        'registry-1.docker.io/v2/library/postgres/manifests/16': (r: ClientRequest) =>
            r.hasHeader('Authorization', 'Bearer pull-token')
                ? Http.response('', 200, { 'Docker-Content-Digest': NEW_PG })
                : Http.response('', 401, { 'WWW-Authenticate': 'Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:library/postgres:pull"' }),
        'registry-1.docker.io/v2/library/nginx/manifests/alpine': Http.response('', 200, { 'Docker-Content-Digest': NGINX }),
        'ghcr.io/v2/acme/private/manifests/1': (r: ClientRequest) =>
            r.hasHeader('Authorization', 'Basic ' + Buffer.from('bot:secret').toString('base64'))
                ? Http.response('', 200, { 'Docker-Content-Digest': NGINX })
                : Http.response('', 401, { 'WWW-Authenticate': 'Basic realm="ghcr"' }),
    });
}

/** name, image, image id, digests */
async function imageMachine(containers: [string, string, string, string][] = [], version = 'v0.1.1-pre.49'): Promise<[Workspace, Machine]> {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    const list: [string, string, string, string][] =
        containers.length > 0
            ? containers
            : [
                  ['shop-db-1', 'postgres:16', OLD_PG, 'postgres@' + OLD_PG],
                  ['shop-web-1', 'nginx:alpine', NGINX, 'nginx@' + NGINX],
                  ['shop-app-1', 'shop-app:latest', 'sha256:' + '4'.repeat(64), ''],
              ];
    const services = list.map(([name, image, id, digests], i) => {
        const details: Bag = { image, image_id: id };
        if (digests !== '') details.image_digests = digests;
        return { key: 'docker:abc00000000' + i, name, manager: 'compose', kind: 'container', status: 'running', details };
    });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: version, inventory: { services } }).save();

    return [workspace, machine];
}

const owner = async (workspace: Workspace): Promise<User> => (await workspace.owner())!;
const byContainer = async (machine: Machine) => new Map((await machine.containerImages().get()).map((row) => [row.container, row]));

test('image references read the way Docker reads them', () => {
    const pg = ImageReference.parse('postgres:16')!;
    expect([pg.registry, pg.repository, pg.tag, pg.display()]).toEqual(['docker.io', 'library/postgres', '16', 'postgres:16']);

    const ghcr = ImageReference.parse('ghcr.io/Acme/App')!;
    expect([ghcr.registry, ghcr.repository, ghcr.tag, ghcr.apiHost()]).toEqual(['ghcr.io', 'acme/app', 'latest', 'ghcr.io']);

    const local = ImageReference.parse('localhost:5000/team/app:2')!;
    expect([local.registry, local.repository, local.tag]).toEqual(['localhost:5000', 'team/app', '2']);

    expect(ImageReference.parse('redis@sha256:abc')).toBeNull();
    expect(ImageReference.parse(OLD_PG)).toBeNull();

    expect(pg.digestsIn(['postgres@' + OLD_PG, 'docker.io/library/postgres@' + NEW_PG, 'mirror.example.com/postgres@' + NGINX])).toEqual([OLD_PG, NEW_PG]);
});

test('a check says which containers have a newer image, signing in where the registry asks', async () => {
    fakeRegistries();
    const [, machine] = await imageMachine();

    expect(await ImageUpdates.make().check(machine)).toBe(1);

    const rows = await byContainer(machine);
    expect(rows.get('shop-db-1')!.state).toBe('available');
    expect(rows.get('shop-db-1')!.remote_digest).toBe(NEW_PG);
    expect(rows.get('shop-db-1')!.available_since).not.toBeNull();
    expect(rows.get('shop-web-1')!.state).toBe('current');
    expect(rows.get('shop-app-1')!.state).toBe('local');

    // A tag on many machines is asked about once an hour, and a container that's gone goes too.
    await machine.forceFill({ inventory: { services: ((machine.inventory as Bag).services as unknown[]).slice(0, 1) } }).save();
    const since = rows.get('shop-db-1')!.available_since!;
    travel(5).minutes();
    await ImageUpdates.make().check(machine);
    Http.assertSentCount(4);
    expect((await machine.containerImages().pluck<string>('container')).map(String)).toEqual(['shop-db-1']);
    expect((await machine.containerImages().first())!.available_since!.equalTo(since)).toBe(true);
});

test('a machine removed while its check asks the registries is skipped, not written to', async () => {
    const [, machine] = await imageMachine();
    // Asked first, so it wins over the usual registries below.
    Http.fake({
        'registry-1.docker.io/v2/library/nginx/manifests/alpine': async () => {
            await Machine.query().whereKey(machine.id).delete();
            return Http.response('', 200, { 'Docker-Content-Digest': NGINX });
        },
    });
    fakeRegistries();

    expect(await ImageUpdates.make().check(machine)).toBe(0);
    expect(await ContainerImage.query().count()).toBe(0);
});

test('private images are checked with the workspace’s registry login, and never on a private network', async () => {
    fakeRegistries();
    const [workspace, machine] = await imageMachine([
        ['private-1', 'ghcr.io/acme/private:1', NGINX, 'ghcr.io/acme/private@' + NGINX],
        ['internal-1', 'registry.internal/team/app:1', NGINX, 'registry.internal/team/app@' + NGINX],
    ]);

    await ImageUpdates.make().check(machine);
    const rows = await byContainer(machine);
    expect(rows.get('private-1')!.state).toBe('unknown');
    expect(rows.get('private-1')!.error).toContain('Settings › Registries');
    expect(rows.get('internal-1')!.state).toBe('unknown');
    expect(rows.get('internal-1')!.error).toContain('private network');
    Http.assertNotSent((r) => r.url().includes('registry.internal'));

    await workspace.containerRegistries().create({ host: 'ghcr.io', username: 'bot', password: 'secret', user_id: workspace.owner_id });
    await ImageUpdates.make().check(machine);
    expect(await machine.containerImages().where('container', 'private-1').value('state')).toBe('current');
});

test('machines on an older daemon aren’t checked, and nothing is recorded for them', async () => {
    fakeRegistries();
    const [, machine] = await imageMachine([], 'v0.1.1-pre.48');

    expect((await ImageUpdates.due()).map((m) => m.id)).not.toContain(machine.id);
    await artisan('images:check').assertSuccessful();
    expect(await ContainerImage.query().count()).toBe(0);
});

test('updating a container queues the update with the registry logins, and its result marks it current', async () => {
    fakeRegistries();
    const [workspace, machine] = await imageMachine();
    await workspace.containerRegistries().create({ host: 'docker.io', username: 'me', password: 'hub-token', user_id: workspace.owner_id });
    await ImageUpdates.make().check(machine);
    const db = (await machine.containerImages().where('container', 'shop-db-1').first())!;

    const queued = (await actingAs(await owner(workspace)).postJson(workspace.url() + '/container-images/update', { ids: [db.id] })).assertAccepted().json('queued') as Record<string, string>;
    const job = (await DaemonJob.query().findOrFail(queued[db.id]))!;
    expect(job.kind).toBe('image_update');
    expect((job.command as { job: Bag }).job).toEqual({ type: 'image_update', service: 'docker:abc000000000' });
    Http.assertSent((r) => r.url().includes('127.0.0.1:8090') && ((r.data().command as { job: { registries?: { password?: string }[] } } | undefined)?.job.registries?.[0]?.password ?? null) === 'hub-token');
    expect(await Activity.query().where('action', 'service.image_update').value('meta')).toEqual({ image: 'postgres:16' });

    // Asking again while it runs doesn't queue a second one.
    (await actingAs(await owner(workspace)).postJson(workspace.url() + '/container-images/update', { ids: [db.id] })).assertAccepted();
    expect(await DaemonJob.query().where('kind', 'image_update').count()).toBe(1);

    await job.forceFill({ state: 'succeeded', result: { service: 'docker:fff000000000', updated: true, image_id: NEW_PG } }).save();
    await ImageUpdates.finished(job);
    const fresh = (await db.fresh())!;
    expect(fresh.state).toBe('current');
    expect(fresh.service_key).toBe('docker:fff000000000');
    expect(fresh.image_id).toBe(NEW_PG);
    expect(fresh.scanned_at).toBeNull();
});

test('only people who manage machines can update, on machines whose daemon knows how', async () => {
    fakeRegistries();
    const [workspace, machine] = await imageMachine([], 'v0.1.1-pre.49');
    await ImageUpdates.make().check(machine);
    const db = (await machine.containerImages().where('container', 'shop-db-1').first())!;

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).postJson(workspace.url() + '/container-images/update', { ids: [db.id] })).assertForbidden();

    await machine.forceFill({ daemon_version: 'v0.1.1-pre.48' }).save();
    (await actingAs(await owner(workspace)).postJson(workspace.url() + '/container-images/update', { ids: [db.id] }))
        .assertConflict()
        .assertJsonFragment({ error: 'Its ServerOS daemon is too old to update container images. Update it from the machine’s page first.' });

    // Another workspace's container isn't found.
    const other = await WorkspaceFactory.new().create();
    (await actingAs(await owner(other)).postJson(other.url() + '/container-images/update', { ids: [db.id] })).assertNotFound();
});

test('the Updates page lists containers, newer images first', async () => {
    fakeRegistries();
    const [workspace, machine] = await imageMachine();
    await ImageUpdates.make().check(machine);

    (await actingAs(await owner(workspace)).get(workspace.url() + '/updates?view=containers'))
        .assertOk()
        .assertInertia((page) =>
            page
                .component('workspace/Updates')
                .where('view', 'containers')
                .where('containers.0.container', 'shop-db-1')
                .where('containers.0.state', 'available')
                .where('containers.0.machine', 'web-1')
                .has('containers', 3),
        );
});

test('the machine lists Docker’s images and volumes and removes only what was picked', async () => {
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const [workspace, machine] = await imageMachine();
    const url = workspace.url() + '/machines/' + machine.id;
    const ownerUser = await owner(workspace);

    const jobId = String((await actingAs(ownerUser).postJson(`${url}/docker`)).assertAccepted().json('jobId'));
    expect(((await DaemonJob.query().findOrFail(jobId)).command as { job: Bag }).job).toStrictEqual({ type: 'docker_resources' });
    await DaemonJob.query()
        .whereKey(jobId)
        .update({
            state: 'succeeded',
            finished_at: now(),
            result: JSON.stringify({
                images: [{ id: OLD_PG, tags: [], size: 400, created: 1700000000, containers: [] }],
                volumes: [{ name: 'pgdata', size: 900, project: 'shop', anonymous: false, containers: ['shop-db-1'] }],
                build_cache: { size: 130, reclaimable: 100 },
            }),
        });
    (await actingAs(ownerUser).getJson(`${url}/docker/${jobId}`))
        .assertOk()
        .assertJsonPath('images.0.id', OLD_PG)
        .assertJsonPath('volumes.0.containers', ['shop-db-1'])
        .assertJsonPath('buildCache.reclaimable', 100);

    (await actingAs(ownerUser).postJson(`${url}/docker/prune`, { images: ['postgres'] })).assertUnprocessable();
    (await actingAs(ownerUser).postJson(`${url}/docker/prune`, {})).assertUnprocessable();

    const pruneId = String(
        (await actingAs(ownerUser).postJson(`${url}/docker/prune`, { images: [OLD_PG], volumes: ['old_data'], build_cache: true })).assertAccepted().json('jobId'),
    );
    expect(((await DaemonJob.query().findOrFail(pruneId)).command as { job: Bag }).job).toStrictEqual({
        type: 'docker_prune',
        images: [OLD_PG],
        volumes: ['old_data'],
        build_cache: true,
    });
    expect(await Activity.query().where('action', 'machine.docker_prune').value('meta')).toStrictEqual({ images: 1, volumes: 1, build_cache: true });

    await DaemonJob.query()
        .whereKey(pruneId)
        .update({
            state: 'succeeded',
            finished_at: now(),
            result: JSON.stringify({ images: [{ id: OLD_PG, size: 400 }], volumes: [], build_cache: 100, skipped: [{ volume: 'old_data', reason: 'used by shop-db-1' }] }),
        });
    (await actingAs(ownerUser).getJson(`${url}/docker/${pruneId}`)).assertJson({
        removedImages: 1,
        removedVolumes: 0,
        reclaimed: 500,
        skipped: [{ name: 'old_data', reason: 'used by shop-db-1' }],
    });

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    (await actingAs(viewer).postJson(`${url}/docker`)).assertForbidden();
    (await actingAs(viewer).postJson(`${url}/docker/prune`, { build_cache: true })).assertForbidden();

    const [old, oldMachine] = await imageMachine([], 'v0.1.1-pre.48');
    (await actingAs(await owner(old)).postJson(old.url() + '/machines/' + oldMachine.id + '/docker')).assertConflict();
});

test('a machine whose policy keeps Docker images can list them, but nothing can clean them up', async () => {
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const [workspace, machine] = await imageMachine();
    const url = workspace.url() + '/machines/' + machine.id;
    const ownerUser = await owner(workspace);
    const keeps = await workspace.machinePolicies().create({ name: 'Hosts', docker_cleanup: false });
    const page = async (cleanup: boolean) =>
        (await actingAs(ownerUser).get(url)).assertOk().assertInertia((props: AssertableInertia) => props.where('dockerCleanup', cleanup));

    await page(true);
    await machine.forceFill({ machine_policy_id: keeps.id }).save();
    await page(false);

    (await actingAs(ownerUser).postJson(`${url}/docker`)).assertAccepted();
    (await actingAs(ownerUser).postJson(`${url}/docker/prune`, { images: [OLD_PG], build_cache: true }))
        .assertConflict()
        .assertExactJson({ error: 'This machine’s policy keeps its Docker images, so clean-up is off.' });

    const prune = { type: 'docker_prune', images: [OLD_PG], volumes: [], build_cache: false };
    const queue = DaemonJobQueue.make();
    const fresh = (await machine.fresh())!;
    await expect(queue.queue(fresh, ownerUser, 'docker_prune', prune, null)).rejects.toThrow('clean-up is off');
    await expect(queue.queue(fresh, ownerUser, 'discover', { type: 'discover' }, null, 300, { then: { kind: 'docker_prune', job: prune, service: null } })).rejects.toThrow('clean-up is off');
    expect(await DaemonJob.query().pluck('kind')).toStrictEqual(['docker_resources']);
    expect(await Activity.query().where('action', 'machine.docker_prune').count()).toBe(0);

    await keeps.update({ docker_cleanup: true });
    (await actingAs(ownerUser).postJson(`${url}/docker/prune`, { build_cache: true })).assertAccepted();
});

test('an image’s packages are matched against OSV, keeping only what its distribution has fixed', async () => {
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        'api.osv.dev/v1/querybatch': (r: ClientRequest) =>
            Http.response({
                results: (r.data().queries as { package: { name: string } }[]).map((q) => ({
                    vulns: q.package.name === 'openssl' ? [{ id: 'DEBIAN-CVE-2026-1111' }, { id: 'DEBIAN-CVE-2026-2222' }] : [],
                })),
            }),
        'api.osv.dev/v1/vulns/DEBIAN-CVE-2026-1111': Http.response({
            id: 'DEBIAN-CVE-2026-1111',
            upstream: ['CVE-2026-1111'],
            summary: 'OpenSSL overflow',
            severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' }],
            affected: [{ package: { name: 'openssl', ecosystem: 'Debian:12' }, ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '3.0.16-1~deb12u1' }] }] }],
        }),
        'api.osv.dev/v1/vulns/DEBIAN-CVE-2026-2222': Http.response({
            id: 'DEBIAN-CVE-2026-2222',
            upstream: ['CVE-2026-2222'],
            affected: [{ package: { name: 'openssl', ecosystem: 'Debian:12' }, ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '0' }] }] }],
        }),
    });
    const [workspace, machine] = await imageMachine();
    await machine.containerImages().create({ container: 'shop-db-1', service_key: 'docker:abc000000000', image: 'postgres:16', image_id: OLD_PG, state: 'available' });

    const scanner = ImageScanner.make();
    expect(await scanner.queue()).toBe(1);
    const row = (await machine.containerImages().first())!;
    const job = (await DaemonJob.query().findOrFail(row.scan_job_id))!;
    expect((job.command as { job: Bag }).job).toEqual({ type: 'image_packages', image: OLD_PG });
    // Waiting on the machine: nothing to look up, and it isn't asked twice.
    expect(await scanner.process()).toBe(0);
    expect(await scanner.queue()).toBe(0);

    await job
        .forceFill({
            state: 'succeeded',
            result: {
                os: { id: 'debian', version_id: '12' },
                manager: 'dpkg',
                packages: [
                    { name: 'libssl3', version: '3.0.15-1~deb12u1', source: 'openssl', source_version: '3.0.15-1~deb12u1' },
                    { name: 'bash', version: '5.2.15-2+b7', source: 'bash', source_version: '5.2.15-2+b7' },
                ],
            },
        })
        .save();
    expect(await scanner.process()).toBe(1);
    const fresh = (await row.fresh())!;
    expect(fresh.scan_job_id).toBeNull();
    expect(fresh.scanned_at).not.toBeNull();

    const finding = await ImageVulnerability.query().with('vulnerability').sole();
    const vulnerability = finding.getRelation('vulnerability') as Vulnerability;
    expect(vulnerability.cve).toBe('CVE-2026-1111');
    expect(vulnerability.severity).toBe('critical');
    expect([finding.source, finding.installed, finding.fixed_in]).toEqual(['openssl', '3.0.15-1~deb12u1', '3.0.16-1~deb12u1']);

    (await actingAs(await owner(workspace)).getJson(workspace.url() + '/container-images/' + row.id + '/vulnerabilities'))
        .assertOk()
        .assertJsonPath('findings.0.cve', 'CVE-2026-1111')
        .assertJsonPath('findings.0.fixedIn', '3.0.16-1~deb12u1');

    // Once no container runs that image, its findings are resolved.
    fakeRegistries();
    await machine.forceFill({ inventory: { services: [] } }).save();
    await ImageUpdates.make().check(machine);
    expect(await ImageVulnerability.query().whereNull('resolved_at').count()).toBe(0);
});
