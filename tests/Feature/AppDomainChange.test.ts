/** tests/Feature/AppDomainChangeTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http, type Request as ClientRequest } from '@/server/httpClient';
import { now, travel, travelBack } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { ImageDeploy } from '@/server/support/Deploys/ImageDeploy';
import { ImageReference } from '@/server/support/Images/ImageReference';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, mcpCall, mcpKey, pestTest } from '@tests/harness';
import { withQueryLog } from '@tests/Support/logs/queryLog';
import { fakeGateway, ownerOf, sentJobs } from './AppsDeploy.helpers';

type Bag = Record<string, unknown>;

const imageDigest = (): string => 'sha256:' + 'c0'.repeat(32);

/** A machine running "web", deployed from a prebuilt image with settings, files and a volume that a domain change must not touch. */
async function imageApp(domains: string[] = ['acme.io'], image = 'ghcr.io/acme/web:1.4', env: Record<string, string> = {}): Promise<[Workspace, Machine, string, Bag]> {
    fakeGateway();

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '203.0.113.7' });
    const commit = ImageDeploy.commitOf(imageDigest());
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            daemon_version: 'v0.2.0',
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [
                    {
                        key: 'docker:' + commit.slice(0, 12),
                        name: 'serveros-web-' + commit.slice(0, 12),
                        kind: 'container',
                        manager: 'docker',
                        status: 'running',
                        ports: [8080],
                        confidence: 90,
                        details: { managed: 'true', image: 'ghcr.io/acme/web:1.4' },
                    },
                ],
            },
        })
        .save();

    const job: Bag = {
        ...ImageDeploy.job({ service: 'web', port: 8080, health_path: '/up' }, ImageReference.parse(image)!, imageDigest(), {
            ...env,
            ...Object.fromEntries(Object.entries({ APP_URL: 'https://acme.io', API_URL: 'https://api.acme.io', SECRET: 'keep-me' }).filter(([k]) => !(k in env))),
        }),
        domains,
        volumes: [{ name: 'uploads', path: '/srv/uploads' }],
    };
    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'web',
        state: 'succeeded',
        log: [],
        command: { job },
    });

    return [workspace, machine, workspace.url(`/machines/${machine.id}`), job];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sentImageDeploy(): Record<string, any> {
    const jobs = sentJobs();
    expect(jobs).toHaveLength(1);

    return jobs[0];
}

test('an app deployed from an image can change its domain on its page', async () => {
    const [workspace, , url] = await imageApp();

    (await actingAs(await ownerOf(workspace)).get(`${url}/services/app:web`))
        .assertOk()
        .assertInertia((page) => page.where('app.domains', ['acme.io']).where('app.canMove', true));
});

test('an image app moves to a new domain with the same image, settings, files and volumes', async () => {
    const [workspace, , url, before] = await imageApp();

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/apps/web/domain`, { domain: 'https://acme.dev/', move_settings: true })).assertAccepted();

    const job = sentImageDeploy();
    expect(job.domains).toEqual(['acme.dev']);
    expect(job.repo).toBe('');
    expect(job.commit).toBe(before.commit);
    expect(job.files).toEqual(before.files);
    expect(job.volumes).toEqual(before.volumes);
    expect(job.port).toBe(8080);
    expect(job.health.path).toBe('/up');
    expect(job.env).toEqual({ APP_URL: 'https://acme.dev', API_URL: 'https://api.acme.io', SECRET: 'keep-me' });
});

test('other domains are added beside the main one, and its wildcard and settings stay', async () => {
    const [workspace, , url, before] = await imageApp(['acme.io', '*.acme.io']);

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/apps/web/domain`, { domain: 'acme.io', others: ['WWW.acme.io', 'https://acme.co/', 'www.acme.io', 'acme.io'] })).assertAccepted();

    const job = sentImageDeploy();
    expect(job.domains).toEqual(['acme.io', '*.acme.io', 'www.acme.io', 'acme.co']);
    expect(job.env).toEqual(before.env);
});

test('changing the main domain keeps the other domains and moves only the main one in settings', async () => {
    const [workspace, , url] = await imageApp(['acme.io', 'www.acme.io']);

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/apps/web/domain`, { domain: 'acme.dev', move_settings: true })).assertAccepted();

    const job = sentImageDeploy();
    expect(job.domains).toEqual(['acme.dev', 'www.acme.io']);
    expect(job.env.APP_URL).toBe('https://acme.dev');
});

test('an empty list of other domains removes them', async () => {
    const [workspace, , url] = await imageApp(['acme.io', 'www.acme.io', 'acme.co']);

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/apps/web/domain`, { domain: 'acme.io', others: [] })).assertAccepted();

    expect(sentImageDeploy().domains).toEqual(['acme.io']);
});

test('the same domains twice, a bad other domain, or one another app serves is refused, and nothing is sent', async () => {
    const [workspace, machine, url] = await imageApp(['acme.io', 'www.acme.io']);
    const owner = await ownerOf(workspace);
    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'deploy',
        service: 'blog',
        state: 'running',
        log: [],
        command: { job: { type: 'deploy', service: 'blog', repo: 'https://github.com/acme/blog.git', commit: 'b'.repeat(40), domains: ['blog.acme.io'], port: 3000 } },
    });

    (await actingAs(owner).postJson(`${url}/apps/web/domain`, { domain: 'acme.io', others: ['www.acme.io'] })).assertUnprocessable().assertJsonValidationErrors({ domain: 'already on that domain' });

    (await actingAs(owner).postJson(`${url}/apps/web/domain`, { domain: 'acme.io', others: ['not a domain'] })).assertUnprocessable().assertJsonValidationErrors('others');

    (await actingAs(owner).postJson(`${url}/apps/web/domain`, { domain: 'acme.io', others: ['blog.acme.io'] })).assertUnprocessable().assertJsonValidationErrors({ others: 'blog’s domain' });

    Http.assertNotSent((request: ClientRequest) => request.url().endsWith('/commands'));
});

test('over MCP, get_app says an image app’s domain can change and set_app_domain adds other domains', async () => {
    const [workspace, , , before] = await imageApp();
    const key = await mcpKey(workspace);

    expect((await mcpCall(workspace, key, 'get_app', { machine: 'web-1', app: 'web' })).text).toContain('"canChangeDomain":true');

    const result = await mcpCall(workspace, key, 'set_app_domain', { machine: 'web-1', app: 'web', domain: 'acme.io', others: ['www.acme.io'] });

    expect(result.error, result.text).toBe(false);
    expect((result.data as Bag).domains).toEqual(['acme.io', 'www.acme.io']);
    const job = sentImageDeploy();
    expect(job.domains).toEqual(['acme.io', 'www.acme.io']);
    expect(job.files).toEqual(before.files);
    expect(job.env).toEqual(before.env);
});

pestTest(
    'moving an image app never rewrites its image, even on a registry at the old domain',
    { 'registry on the domain': ['acme.io/web:1.4'], 'registry on a subdomain': ['registry.acme.io/web:1.4'] },
    async (image: string) => {
        const [workspace, , url, before] = await imageApp(['acme.io'], image);
        expect((before.files as Record<string, string>)[ImageDeploy.DOCKERFILE]).toContain('acme.io/web');

        (await actingAs(await ownerOf(workspace)).postJson(`${url}/apps/web/domain`, { domain: 'acme.dev', move_settings: true })).assertAccepted();

        const job = sentImageDeploy();
        expect(job.files).toEqual(before.files);
        expect(job.env.APP_URL).toBe('https://acme.dev');
    },
);

test('only the main domain as a whole host moves in settings, and only those settings are listed', async () => {
    const [workspace, , url] = await imageApp(['acme.io', 'www.acme.io'], undefined, {
        WWW_URL: 'https://www.acme.io',
        MAIL_FROM: 'hi@acme.io',
        OTHER: 'https://acme.io.example.com',
    });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(`${url}/services/app:web`))
        .assertOk()
        .assertInertia((page) => page.where('app.mentions', ['MAIL_FROM', 'APP_URL']));

    (await actingAs(owner).postJson(`${url}/apps/web/domain`, { domain: 'acme.dev', move_settings: true })).assertAccepted();

    // In order, as PHP's toBe compares arrays.
    expect(Object.entries(sentImageDeploy().env)).toEqual(
        Object.entries({
            WWW_URL: 'https://www.acme.io',
            MAIL_FROM: 'hi@acme.dev',
            OTHER: 'https://acme.io.example.com',
            APP_URL: 'https://acme.dev',
            API_URL: 'https://api.acme.io',
            SECRET: 'keep-me',
        }),
    );
});

test('after a rollback, a domain change sends the version rolled back to', async () => {
    const [workspace, machine, url, before] = await imageApp();
    const newer = 'sha256:' + 'd1'.repeat(32);

    travel(60_000);
    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'web',
        state: 'succeeded',
        log: [],
        command: { job: { ...before, commit: ImageDeploy.commitOf(newer), files: { [ImageDeploy.DOCKERFILE]: `FROM ghcr.io/acme/web:1.5@${newer}\n` } } },
    });
    travel(60_000);
    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'rollback',
        service: 'web',
        state: 'succeeded',
        log: [],
        result: { commit: before.commit },
        command: { type: 'rollback', service: 'web', release: String(before.commit).slice(0, 12) },
    });
    travelBack();

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/apps/web/domain`, { domain: 'acme.dev' })).assertAccepted();

    const job = sentImageDeploy();
    expect(job.commit).toBe(before.commit);
    expect(job.files).toEqual(before.files);
});

test('checking that the main and other domains are free reads the machine’s deploys once', async () => {
    const [workspace, , url] = await imageApp();
    const others = Array.from({ length: 20 }, (_, i) => `w${i + 1}.acme.io`);

    const owner = await ownerOf(workspace);
    const { queries } = await withQueryLog(async () => (await actingAs(owner).postJson(`${url}/apps/web/domain`, { domain: 'acme.io', others })).assertAccepted());

    const reads = queries.filter((query) => query.includes('"service" != ?'));
    expect(reads).toHaveLength(1);
    expect(sentImageDeploy().domains).toEqual(['acme.io', ...others]);
});
