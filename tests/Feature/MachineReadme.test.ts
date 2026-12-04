/** tests/Feature/MachineReadmeTest.php */
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { Http, type Request as HttpRequest } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { WriteMachineReadme } from '@/server/jobs/WriteMachineReadme';
import { Activity } from '@/server/models/Activity';
import { AssistantAllowance } from '@/server/support/Assistant/AssistantAllowance';
import { MachineReadmes } from '@/server/support/Machines/Readme/MachineReadmes';
import { ReadmeWords } from '@/server/support/Machines/Readme/ReadmeWords';
import { parseUrl } from '@/server/support/Integrations/php';
import type { Workspace } from '@/server/models/Workspace';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import { MachineReadme } from '@/server/models/MachineReadme';
import type { User } from '@/server/models/User';
import { Queue } from '@/server/queue';
import { ReadmeFacts } from '@/server/support/Machines/Readme/ReadmeFacts';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, pestTest, withHeaders } from '@tests/harness';
import { GiB, readmeMachine } from './MachineReadme.helpers';

beforeEach(() => {
    config({ 'services.groq.key': '', 'daemon.gateway_secret': 'test-gateway-secret' });
});

test('the facts come from what the panel stores: wiring, services, data, risks and what looks good', async () => {
    const [, web] = await readmeMachine();

    const facts = await new ReadmeFacts().build(web);

    expect(facts.machine).toMatchObject({ name: 'web-1', provider: 'Hetzner', plan: 'CX32', city: 'Falkenstein', os: 'Ubuntu 24.04', upDays: 41 });
    expect(facts.sites).toEqual(['shop.northwind.dev']);
    expect(facts.open).toEqual([22, 80, 443]);

    expect(facts.wiring.entry).toMatchObject({ id: 'systemd:nginx.service', name: 'nginx', port: 443, state: 'live' });
    expect(facts.wiring.apps).toHaveLength(1);
    expect(facts.wiring.apps[0]).toMatchObject({ id: 'app:shop', name: 'shop', port: 3000, routed: true });
    expect(facts.wiring.deps.map((d) => [d.name, d.machine?.name ?? null, d.port, d.private])).toEqual([
        ['redis', null, 6379, false],
        ['postgres', 'db-1', null, true],
    ]);

    const services = Object.fromEntries(facts.services.map((s) => [s.id, s]));
    expect(facts.services.map((s) => s.id)).toEqual(['systemd:nginx.service', 'app:shop', 'container:serveros-redis-redis-1', 'systemd:fail2ban.service']);
    expect(services['systemd:nginx.service']).toMatchObject({ how: 'system', ports: [80, 443] });
    expect(services['app:shop']).toMatchObject({ how: 'docker', repo: 'northwind/shop', branch: 'main', deploysOnPush: true, domains: ['shop.northwind.dev'], project: 'Shop' });
    expect(services['container:serveros-redis-redis-1']).toMatchObject({ name: 'redis', kind: 'cache', logo: 'redis' });

    const data = Object.fromEntries(facts.data.map((row) => [row.where, row]));
    expect(data['/mnt/uploads']).toMatchObject({ what: 'Uploads', size: 18 * GiB, tone: 'good' });
    expect(data['/mnt/uploads'].backup.startsWith('Every day to Storage Box')).toBe(true);
    expect(data['Inside its container']).toMatchObject({ what: 'redis', tone: 'none', backup: 'Not backed up, it’s a cache' });
    expect(data['postgres on db-1']).toMatchObject({ tone: 'good', backup: 'With db-1’s backups' });

    expect(facts.risks.map((r) => r.id)).toEqual(['security-openssl', `restore-${web.id}-never`]);
    expect(facts.risks[0]).toMatchObject({
        severity: 'urgent',
        title: 'openssl has 2 critical bugs, and one is being exploited.',
        detail: 'The fix is in the 3 security updates waiting for web-1.',
        kind: 'updates',
        action: 'Install updates',
    });
    expect(facts.risks[1].title).toBe('The backups of shop have never been restored.');

    expect(facts.good.map((g) => g.id)).toEqual(['ports', 'ssh-keys', 'auto-updates', 'backups', 'certificates', 'uptime']);
    expect(facts.good[0].text).toBe('Only ports 22, 80 and 443 are open to the internet.');
    expect(facts.good[4].text).toBe('HTTPS certificates renew on their own. The next one is due in 62 days.');
});

test('a risk or a good line only shows when a fact backs it', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'bare-1' });
    await machine
        .forceFill({
            uid: randomUUID(),
            last_seen_at: now(),
            backup_schedule: 'off',
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [{ key: 'systemd:redis-server.service', name: 'redis-server', kind: 'cache', manager: 'systemd', status: 'running', ports: [6379], details: [] }],
            },
        })
        .save();

    const facts = await new ReadmeFacts().build((await machine.fresh()) as Machine);

    expect(facts.risks).toEqual([]);
    expect(facts.good).toEqual([]);
    expect(facts.open).toBeNull();
    expect(facts.wiring).toEqual({ entry: null, apps: [], deps: [] });
    expect(facts.data.map((row) => row.backup)).toEqual(['Not backed up, it’s a cache']);
});

type Bag = Record<string, unknown>;

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

const writeReadme = (machineId: number) => new WriteMachineReadme(machineId).handle(new ReadmeFacts(), new ReadmeWords());

const sections = async (machineId: number): Promise<MachineReadme> => MachineReadme.query().where('machine_id', machineId).sole();

/** fakeReadmeModel(): the workspace's model answers with these words. */
function fakeReadmeModel(answer: Bag): void {
    config({ 'services.groq.key': 'test-key', 'services.groq.model': 'openai/gpt-oss-120b' });
    Http.fake({
        'api.groq.com/*': Http.response({
            model: 'openai/gpt-oss-120b',
            choices: [{ message: { content: JSON.stringify(answer) } }],
        }),
    });
}

function goodReadmeAnswer(): Bag {
    return {
        intro: 'web-1 is a Hetzner CX32 in Falkenstein running Ubuntu 24.04. It serves **shop.northwind.dev**. nginx takes the web traffic and hands it to the shop app, which keeps its cache in Redis here and its data in Postgres on **db-1**. One thing needs you now: !!an openssl bug that’s being exploited!!.',
        wiring: 'Requests come in through nginx on port 443 and go to shop. shop uses redis on this machine and reaches postgres on **db-1** over the private network.',
        services: {
            'systemd:nginx.service': 'Takes every request on ports 80 and 443 and passes it to the right app.',
            'app:shop': 'The Shop website. A push to main on northwind/shop deploys a new version.',
            'container:serveros-redis-redis-1': 'The Shop’s cache.',
            'made:up': 'Something that isn’t there.',
        },
    };
}

const messageContent = (request: HttpRequest): string => String(((request.data() as Bag).messages as Bag[] | undefined)?.[1]?.content ?? '');

test('the words come from the workspace’s model, checked against the facts, and are stored', async () => {
    const [workspace, web] = await readmeMachine();
    fakeReadmeModel(goodReadmeAnswer());

    await writeReadme(web.id);

    const readme = await sections(web.id);
    expect(readme.state).toBe(MachineReadme.READY);
    expect(readme.source).toBe('ai');
    expect(readme.model).toBe('openai/gpt-oss-120b');
    expect(readme.reason).toBeNull();
    expect(readme.facts_hash).toBe(ReadmeWords.hash(await new ReadmeFacts().build(web)));
    const stored = readme.sections as Bag;
    expect(stored.intro).toContain('!!an openssl bug that’s being exploited!!');
    expect(Object.keys(stored.services as Bag)).toEqual(expect.arrayContaining(['systemd:nginx.service', 'app:shop']));
    expect(stored.services).not.toHaveProperty(['made:up']);
    expect((await AssistantAllowance.for(workspace)).used).toBe(1);

    Http.assertSent(
        (request: HttpRequest) => request.url().includes('api.groq.com') && messageContent(request).includes('shop.northwind.dev') && !messageContent(request).includes('203.0.113.20'),
    );
});

pestTest<[Bag]>(
    'words that say something the facts don’t back are thrown away for the panel’s own',
    {
        'a port it made up': [{ wiring: 'Requests come in through nginx on port 8443.' }],
        'a site it made up': [{ intro: 'web-1 serves **blog.northwind.dev**.' }],
        'a machine it made up': [{ intro: 'It keeps its data on **db-9**.' }],
        'a path it made up': [{ wiring: 'nginx serves files from /var/www/blog.' }],
        'a risk in a caption': [{ wiring: 'Requests come in through nginx. !!It’s broken!!.' }],
        'the wrong shape': [{ services: 'nginx and shop' }],
    },
    async (change) => {
        const [, web] = await readmeMachine();
        fakeReadmeModel({ ...goodReadmeAnswer(), ...change });

        await writeReadme(web.id);

        const readme = await sections(web.id);
        expect(readme.source).toBe('panel');
        expect(readme.reason).toBe('rejected');
        expect(String((readme.sections as Bag).intro).startsWith('web-1 is a Hetzner CX32 in Falkenstein running Ubuntu 24.04.')).toBe(true);
    },
);

pestTest<[string]>(
    'with no model, out of messages, or when the model fails, the panel writes the words itself and says why',
    [['no_model'], ['quota'], ['error']],
    async (reason) => {
        const [workspace, web] = await readmeMachine();
        if (reason === 'quota') {
            fakeReadmeModel(goodReadmeAnswer());
            for (let i = 0; i < AssistantAllowance.PER_HOUR; i++) await AssistantAllowance.take(workspace);
        } else if (reason === 'error') {
            config({ 'services.groq.key': 'test-key' });
            Http.fake({ 'api.groq.com/*': Http.response({ error: { message: 'overloaded' } }, 503) });
        } else {
            Http.fake();
        }

        await writeReadme(web.id);

        const readme = await sections(web.id);
        expect(readme.source).toBe('panel');
        expect(readme.reason).toBe(reason);
        const stored = readme.sections as Bag;
        expect(stored.intro).toBe(
            'web-1 is a Hetzner CX32 in Falkenstein running Ubuntu 24.04. It serves one site, **shop.northwind.dev**. nginx takes the web traffic and hands it to shop. It reaches postgres on **db-1**. One thing needs you now: !!openssl has 2 critical bugs, and one is being exploited!!.',
        );
        expect((stored.services as Bag)['app:shop']).toBe('Serves shop.northwind.dev. A push to main on northwind/shop deploys a new version.');
        if (reason !== 'error') Http.assertNothingSent();

        (await actingAs(await ownerOf(workspace)).get(workspace.url(`/machines/${web.id}/readme`))).assertInertia((page) =>
            page.where('readme.source', 'panel').where('readme.reason', reason).where('readme.writing', false),
        );
    },
);

test('it is written right after the first scan, checked at most once an hour, and written again only when the facts change', async () => {
    Queue.fake();
    let [, web] = await readmeMachine();
    const inventory = web.inventory;
    await web.forceFill({ inventory: null, inventory_scanned_at: null }).save();

    (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${web.uid}/ingest`, { envelopes: [{ v: 1, kind: 'inventory', payload: inventory }] })).assertOk();

    expect((await sections(web.id)).state).toBe(MachineReadme.WRITING);
    Queue.assertPushed(WriteMachineReadme, (job: WriteMachineReadme) => job.machineId === web.id && !job.force);

    fakeReadmeModel(goodReadmeAnswer());
    await writeReadme(web.id);
    await writeReadme(web.id);
    Http.assertSentCount(1);

    Queue.fake();
    await Cache.flush();
    await MachineReadmes.changed((await web.fresh()) as Machine);
    await MachineReadmes.changed((await web.fresh()) as Machine);
    Queue.assertPushed(WriteMachineReadme, 1);

    await web.forceFill({ cpu_percent: 99, memory_used_mb: 2300 }).save();
    await writeReadme(web.id);
    Http.assertSentCount(1);

    web = (await web.fresh()) as Machine;
    const current = web.inventory as Bag;
    const services = [...(current.services as Bag[]), { key: 'systemd:cron.service', name: 'cron', kind: 'other', manager: 'systemd', status: 'running', ports: [], details: [] }];
    await web.forceFill({ inventory: { ...current, services } }).save();
    await writeReadme(web.id);
    Http.assertSentCount(2);
});

test('the page shows the facts at once and the words as Writing until they arrive', async () => {
    Queue.fake();
    const [workspace, web] = await readmeMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(workspace.url(`/machines/${web.id}/readme`)))
        .assertOk()
        .assertInertia((page) =>
            page
                .component('workspace/MachineShow')
                .where('readme.writing', true)
                .where('readme.words', null)
                .where('readme.facts.wiring.entry.name', 'nginx')
                .where('readme.facts.risks.0.id', 'security-openssl'),
        );
    Queue.assertPushed(WriteMachineReadme);

    fakeReadmeModel(goodReadmeAnswer());
    await writeReadme(web.id);

    (await actingAs(owner).get(workspace.url(`/machines/${web.id}/readme`))).assertInertia((page) =>
        page
            .where('readme.writing', false)
            .where('readme.source', 'ai')
            .where(
                'readme.words.services',
                (services: unknown) =>
                    (services as Bag)['app:shop'] === 'The Shop website. A push to main on northwind/shop deploys a new version.' &&
                    (services as Bag)['systemd:fail2ban.service'] === 'A system service.',
            )
            .where('readme.generatedAt', (at: unknown) => Math.abs(now().diffInSeconds(String(at))) < 5),
    );
});

test('the readme opens first the first time each person opens a newly imported machine', async () => {
    Queue.fake();
    const [workspace, web] = await readmeMachine();
    await MachineReadme.forceCreate({ machine_id: web.id, state: MachineReadme.READY, sections: null });
    const sam = await UserFactory.new().create();
    await workspace.members().attach(sam, { role: 'member' });
    const url = workspace.url(`/machines/${web.id}`);
    const owner = (await workspace.related<User>('owner')) as User;

    (await actingAs(owner).get(url)).assertInertia((page) => page.where('defaultTab', 'readme').has('readme.facts'));
    (await actingAs(owner).get(url)).assertInertia((page) => page.where('defaultTab', 'overview').missing('readme'));
    (await actingAs(sam).get(url)).assertInertia((page) => page.where('defaultTab', 'readme'));
    (await actingAs(sam).get(`${url}/overview`)).assertInertia((page) => page.where('defaultTab', 'overview'));

    const seen = (await MachineReadme.query().where('machine_id', web.id).sole()).seen_by ?? {};
    expect(Object.keys(seen).map((id) => Number.parseInt(id, 10))).toEqual([workspace.owner_id, sam.id]);

    const old = await MachineFactory.new().for(workspace).create({ created_at: now().subDays(30) });
    await MachineReadme.forceCreate({ machine_id: old.id, state: MachineReadme.READY });
    (await actingAs(sam).get(workspace.url(`/machines/${old.id}`))).assertInertia((page) => page.where('defaultTab', 'overview'));
});

test('anyone in the workspace can have it written again, a few times an hour', async () => {
    Queue.fake();
    const [workspace, web] = await readmeMachine();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    const url = workspace.url(`/machines/${web.id}/readme`);

    (await actingAs(viewer).from(url).post(url)).assertRedirect(url);

    expect((await sections(web.id)).state).toBe(MachineReadme.WRITING);
    Queue.assertPushed(WriteMachineReadme, (job: WriteMachineReadme) => job.force);
    expect((await Activity.query().where('action', 'machine.readme_write').sole()).subject).toBe('web-1');

    for (let i = 1; i < MachineReadmes.WRITES_PER_HOUR; i++) {
        (await actingAs(viewer).post(url)).assertRedirect();
    }
    (await actingAs(viewer).post(url)).assertRedirect().assertInertiaFlash('toast.type', 'error');
    Queue.assertPushed(WriteMachineReadme, 1);
    expect(await Activity.query().where('action', 'machine.readme_write').count()).toBe(MachineReadmes.WRITES_PER_HOUR);
    expect(await RateLimiter.attempts(MachineReadmes.writeKey(web))).toBe(MachineReadmes.WRITES_PER_HOUR);
});

test('the readme copies as Markdown with every section', async () => {
    const [workspace, web] = await readmeMachine();
    fakeReadmeModel(goodReadmeAnswer());
    await writeReadme(web.id);

    const markdown = String((await new MachineReadmes().page((await web.fresh()) as Machine, await ownerOf(workspace))).markdown);

    expect(markdown.startsWith('# web-1\n')).toBe(true);
    expect(markdown).toContain('One thing needs you now: **an openssl bug that’s being exploited**.');
    expect(markdown).toContain('## How it’s wired\n\n- Internet → nginx `:443`\n- nginx `:443` → shop `:3000`\n- shop `:3000` → redis `:6379`, postgres on db-1, over the private network');
    expect(markdown).toContain('| nginx | Takes every request on ports 80 and 443 and passes it to the right app. | System | `:80` `:443` |');
    expect(markdown).toContain('| Uploads | `/mnt/uploads` | 18 GB | Every day to Storage Box');
    expect(markdown).toContain('- **Urgent:** **openssl has 2 critical bugs, and one is being exploited.** The fix is in the 3 security updates waiting for web-1.');
    expect(markdown).toContain('- Only ports 22, 80 and 443 are open to the internet.');
    expect(markdown).not.toContain('!!');
});

test('add to the code repository commits the readme beside the machine’s file, in the workspace’s pull request', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    config({ 'services.github_app': { id: '12345', slug: 'serveros', client_id: 'Iv1.abc', client_secret: 'shh', private_key: Buffer.from(pem).toString('base64') } });
    const [workspace, web] = await readmeMachine();
    const owner = await ownerOf(workspace);
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'northwind', account_type: 'Organization', repository_ids: null });
    await workspace.forceFill({ code_repository: { repo: 'northwind/infra', branch: 'serveros/export', folder: 'serveros', private: true } }).save();
    await MachineReadme.forceCreate({
        machine_id: web.id,
        state: MachineReadme.READY,
        sections: ReadmeWords.panel(await new ReadmeFacts().build(web)),
        source: 'panel',
        reason: 'no_model',
        generated_at: now(),
    });
    const routes: Record<string, ReturnType<typeof Http.response>> = {
        'POST app/installations/42/access_tokens': Http.response({ token: 'ghs_token' }),
        'GET installation/repositories': Http.response({ repositories: [{ id: 1, full_name: 'northwind/infra', private: true, default_branch: 'main' }] }),
        'GET repos/northwind/infra': Http.response({ default_branch: 'main' }),
        'GET repos/northwind/infra/git/ref/heads/serveros/export': Http.response({ object: { sha: 'head1' } }),
        'GET repos/northwind/infra/git/commits/head1': Http.response({ tree: { sha: 'tree1' } }),
        'GET repos/northwind/infra/git/trees/tree1': Http.response({ tree: [{ path: 'serveros/machines/web-1.yml', type: 'blob', sha: 'y' }] }),
        'POST repos/northwind/infra/git/blobs': Http.response({ sha: 'blob1' }, 201),
        'POST repos/northwind/infra/git/trees': Http.response({ sha: 'tree2' }, 201),
        'POST repos/northwind/infra/git/commits': Http.response({ sha: 'commit2' }, 201),
        'PATCH repos/northwind/infra/git/refs/heads/serveros/export': Http.response({ ref: 'refs/heads/serveros/export' }),
        'GET repos/northwind/infra/pulls': Http.response([{ number: 12, html_url: 'https://github.com/northwind/infra/pull/12' }]),
    };
    Http.fake((request: HttpRequest) => {
        const path = (parseUrl(request.url())?.path ?? '').replace(/^\/+|\/+$/g, '');

        return routes[`${request.method()} ${path}`] ?? Http.response({ message: 'Not Found' }, 404);
    });
    const url = workspace.url(`/machines/${web.id}/readme/github`);

    (await actingAs(owner).get(workspace.url(`/machines/${web.id}/readme`))).assertInertia((page) =>
        page.where('readme.repository', { repo: 'northwind/infra', file: 'web-1.md', connected: true, pullRequest: null }).where('readme.canCommit', true),
    );

    (await actingAs(owner).post(url)).assertRedirect().assertInertiaFlash('toast.message', 'Added web-1.md to pull request #12 on northwind/infra.');

    const sent = (request: HttpRequest): Bag => (request.data() ?? {}) as Bag;
    Http.assertSent(
        (request: HttpRequest) =>
            request.method() === 'POST' && request.url().endsWith('/git/blobs') && Buffer.from(String(sent(request).content ?? ''), 'base64').toString('utf8').startsWith('# web-1\n'),
    );
    Http.assertSent(
        (request: HttpRequest) =>
            request.method() === 'POST' &&
            request.url().endsWith('/git/trees') &&
            JSON.stringify(((sent(request).tree ?? []) as Bag[]).map((entry) => entry.path)) === JSON.stringify(['serveros/machines/web-1.md']),
    );
    Http.assertSent((request: HttpRequest) => request.method() === 'PATCH' && sent(request).sha === 'commit2');
    Http.assertNotSent((request: HttpRequest) => request.method() === 'POST' && request.url().endsWith('/pulls'));
    expect((await Activity.query().where('action', 'github.machine_readme').sole()).meta).toMatchObject({ number: 12, file: 'serveros/machines/web-1.md' });
    expect(((await workspace.fresh()) as Workspace).code_repository?.pull).toEqual({ number: 12, url: 'https://github.com/northwind/infra/pull/12' });

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).post(url)).assertForbidden();
});

test('without a code repository, adding it says where to set one up', async () => {
    const [workspace, web] = await readmeMachine();
    const owner = await ownerOf(workspace);
    Http.fake();

    (await actingAs(owner).get(workspace.url(`/machines/${web.id}/readme`))).assertInertia((page) => page.where('readme.repository', null));
    (await actingAs(owner).post(workspace.url(`/machines/${web.id}/readme/github`))).assertRedirect().assertInertiaFlash('toast.message', 'Pick a repository for your workspace’s code first.');
    Http.assertNothingSent();
    expect(await Activity.query().where('action', 'github.machine_readme').exists()).toBe(false);
});

test('another workspace can’t read the readme or have it written', async () => {
    Queue.fake();
    const [workspace, web] = await readmeMachine();
    const other = await WorkspaceFactory.new().create();
    const mine = await MachineFactory.new().for(other).create();
    const otherOwner = await ownerOf(other);

    (await actingAs(otherOwner).get(workspace.url(`/machines/${web.id}/readme`))).assertForbidden();
    (await actingAs(otherOwner).post(workspace.url(`/machines/${web.id}/readme`))).assertForbidden();
    (await actingAs(otherOwner).get(other.url(`/machines/${web.id}/readme`))).assertNotFound();
    (await actingAs(otherOwner).post(other.url(`/machines/${web.id}/readme`))).assertNotFound();
    (await actingAs(otherOwner).post(other.url(`/machines/${web.id}/readme/github`))).assertNotFound();

    expect(await MachineReadme.query().where('machine_id', web.id).exists()).toBe(false);
    expect(mine.id).not.toBe(web.id);
    Queue.assertNothingPushed();
});
