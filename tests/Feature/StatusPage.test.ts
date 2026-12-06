/** tests/Feature/StatusPageTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Auth } from '@/server/auth';
import { Plan } from '@/server/enums/Plan';
import { config as readConfig } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import type { Monitor } from '@/server/models/Monitor';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import { StatusPage } from '@/server/models/StatusPage';
import { Tag } from '@/server/models/Tag';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { FleetStatusReport } from '@/server/support/StatusPages/FleetStatusReport';
import { StatusDiscordEmbed } from '@/server/support/StatusPages/StatusDiscordEmbed';
import { type Report, StatusReport } from '@/server/support/StatusPages/StatusReport';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, get, getJson, route, Storage, UploadedFile } from '@tests/harness';

type Bag = Record<string, unknown>;

async function statusMachine(plan: Plan | null = Plan.Pro): Promise<[Workspace, Machine]> {
    const factory = WorkspaceFactory.new();
    const workspace = await (plan ? factory.onPlan(plan) : factory.trialExpired()).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'Web One' });
    const service = (key: string, name: string, status: string) => ({ key, name, kind: 'app', manager: 'docker', status, ports: [], confidence: 90 });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [service('docker:aaa', 'serveros-umami-umami-1', 'running'), service('docker:bbb', 'serveros-umami-db-1', 'running'), service('systemd:nginx.service', 'nginx.service', 'failed')],
            },
        })
        .save();

    return [workspace, machine];
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

function statusSettings(workspace: Workspace, machine: Machine): string {
    return workspace.url() + '/machines/' + machine.id;
}

function statusPayload(overrides: Bag = {}): Bag {
    return {
        enabled: true,
        public: true,
        slug: 'web-one',
        title: 'Acme status',
        description: null,
        include_new: true,
        show_uptime: true,
        notice: null,
        notice_kind: null,
        services: [
            { key: 'docker:aaa', shown: true, label: 'Analytics' },
            { key: 'docker:bbb', shown: false, label: null },
            { key: 'systemd:nginx.service', shown: true, label: '' },
        ],
        ...overrides,
    };
}

function fleetPayload(overrides: Bag = {}): Bag {
    return { enabled: true, public: true, slug: 'acme', title: 'Acme status', description: null, notice: null, notice_kind: null, show_uptime: true, machines: null, ...overrides };
}

const forceCreatePage = (attributes: Bag) => StatusPage.query().forceCreate(attributes) as Promise<StatusPage>;
const freshPage = async (page: StatusPage) => (await page.fresh())! as StatusPage;

async function componentsByKey(page: StatusPage): Promise<Record<string, Bag>> {
    const report = await new StatusReport(page).toArray();

    return Object.fromEntries(report.sections.flatMap((s) => s.components).map((c) => [c.key, c as unknown as Bag]));
}

async function statusFleetMachine(workspace: Workspace, name: string, services: Record<string, string>): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: {
                services: Object.entries(services).map(([key, service]) => ({ key, name: service, kind: 'app', manager: 'docker', status: 'running', ports: [], confidence: 90 })),
                listeners: [],
            },
        })
        .save();

    return machine;
}

async function fleetSections(page: WorkspaceStatusPage): Promise<[string | null, string[]][]> {
    const report = await new FleetStatusReport((await page.fresh())! as WorkspaceStatusPage).toArray();

    return report.sections.map((s) => [s.name, s.components.map((c) => c.label)]);
}

async function newFleet(workspace: Workspace, attributes: Bag = {}): Promise<WorkspaceStatusPage> {
    const fleet = new WorkspaceStatusPage({ slug: 'acme', enabled: true, public: true, show_uptime: true, ...attributes });
    fleet.workspace_id = workspace.id;
    await fleet.save();

    return fleet;
}

test('the machine can be renamed and moved to another environment', async () => {
    const [workspace, machine] = await statusMachine();

    (await actingAs(await ownerOf(workspace)).patch(statusSettings(workspace, machine), { name: '  Web Prod  ', environment: 'staging' })).assertRedirect();

    const fresh = (await machine.fresh())!;
    expect(fresh.name).toBe('Web Prod');
    expect(String(fresh.environment)).toBe('staging');
});

test('the settings page offers a free address and every service', async () => {
    const [workspace, machine] = await statusMachine();

    (await actingAs(await ownerOf(workspace)).get(statusSettings(workspace, machine) + '/settings'))
        .assertOk()
        .assertInertia((page) =>
            page
                .component('workspace/MachineSettings')
                .where('planAllows', true)
                .where('statusPage.exists', false)
                .where('statusPage.slug', 'web-one')
                .has('statusPage.services', 3)
                .where('statusPage.services.0.suggested', 'Umami')
                .where('statusPage.services.2.suggested', 'Nginx'),
        );
});

test('numbered nodes keep their number when it is all that tells them apart', async () => {
    expect(
        StatusReport.friendlyNames({
            'docker:n1': 'eu-west-node-1',
            'docker:n2': 'eu-west-node-2',
            'docker:umami': 'serveros-umami-umami-1',
            'systemd:nginx.service': 'nginx.service',
        }),
    ).toEqual({
        'docker:n1': 'Eu West Node 1',
        'docker:n2': 'Eu West Node 2',
        'docker:umami': 'Umami',
        'systemd:nginx.service': 'Nginx',
    });

    const [workspace, machine] = await statusMachine();
    const inventory = machine.inventory as { services: Bag[] };
    inventory.services.push({ key: 'docker:ccc', name: 'serveros-umami-umami-2', kind: 'app', manager: 'docker', status: 'running', ports: [], confidence: 90 });
    await machine.forceFill({ inventory }).save();
    const page = await forceCreatePage({ machine_id: machine.id, slug: 'web-one', enabled: true, public: true, include_new: true, show_uptime: false });

    const labels = Object.fromEntries((await new StatusReport(await freshPage(page)).services()).map((s) => [s.key, s.label]));
    expect(labels['docker:aaa']).toBe('Umami 1');
    expect(labels['docker:ccc']).toBe('Umami 2');
    expect(labels['systemd:nginx.service']).toBe('Nginx');

    (await actingAs(await ownerOf(workspace)).get(statusSettings(workspace, machine) + '/settings')).assertInertia((p) =>
        p.where('statusPage.services.0.suggested', 'Umami 1').where('statusPage.services.3.suggested', 'Umami 2'),
    );
});

test('a status page lists the chosen services, labelled, with live status', async () => {
    const [workspace, machine] = await statusMachine();
    await ServiceGroup.query().forceCreate({ workspace_id: workspace.id, name: 'Web', services: [ServiceGroup.serviceRef(machine.id, 'docker:aaa')] });

    (await actingAs(await ownerOf(workspace)).put(statusSettings(workspace, machine) + '/status-page', statusPayload())).assertRedirect().assertSessionHasNoErrors();

    await Auth.logout();
    (await get('/status/web-one'))
        .assertOk()
        .assertInertia((page) =>
            page
                .component('status/Show')
                .where('status.title', 'Acme status')
                .where('status.overall.label', 'Partial outage')
                .where('status.sections.0.name', 'Web')
                .where('status.sections.0.components.0.label', 'Analytics')
                .where('status.sections.0.components.0.status', 'operational')
                .where('status.sections.1.name', null)
                .where('status.sections.1.components.0.label', 'Nginx')
                .where('status.sections.1.components.0.status', 'down')
                .has('status.days', 90),
        );

    (await getJson('/status/web-one/status.json')).assertOk().assertJsonPath('status.status', 'down').assertJsonCount(2, 'components');

    (await get('/status/web-one/badge.svg')).assertOk().assertHeader('Content-Type', 'image/svg+xml').assertSee('partial outage', false);

    (await get('/status/web-one/embed?view=bar&theme=dark'))
        .assertOk()
        .assertHeader('Content-Security-Policy', 'frame-ancestors *')
        .assertHeaderMissing('X-Frame-Options')
        .assertInertia((page) =>
            page
                .component('status/Embed')
                .where('view', 'bar')
                .where('theme', 'dark')
                .where('pageUrl', route('status.show', { slug: 'web-one' }))
                .where('status.overall.label', 'Partial outage'),
        );
    (await get('/status/web-one/embed?view=nonsense&theme=pink')).assertInertia((page) => page.where('view', 'card').where('theme', 'light'));
});

test('private pages are for the workspace only', async () => {
    const [workspace, machine] = await statusMachine();
    const owner = await ownerOf(workspace);
    await actingAs(owner).put(statusSettings(workspace, machine) + '/status-page', statusPayload({ public: false }));
    await Auth.logout();

    (await get('/status/web-one')).assertRedirect(route('login'));
    (await get('/status/web-one/badge.svg')).assertNotFound();
    (await actingAs(owner).get('/status/web-one/embed')).assertNotFound();
    (await actingAs(await UserFactory.new().create()).get('/status/web-one')).assertNotFound();
    (await actingAs(owner).get('/status/web-one')).assertOk();
});

test('status pages are a Pro feature', async () => {
    const [workspace, machine] = await statusMachine(Plan.Essential);

    (await actingAs(await ownerOf(workspace)).put(statusSettings(workspace, machine) + '/status-page', statusPayload())).assertSessionHasErrors('enabled');
    expect(await StatusPage.query().count()).toBe(0);

    const [pro, proMachine] = await statusMachine();
    await actingAs(await ownerOf(pro)).put(statusSettings(pro, proMachine) + '/status-page', statusPayload({ slug: 'pro-page' }));
    (await get('/status/pro-page')).assertOk();
    await pro.forceFill({ plan: Plan.Essential }).save();
    (await get('/status/pro-page')).assertNotFound();
});

test('addresses are unique and must be tidy', async () => {
    const [workspace, machine] = await statusMachine();
    const [, other] = await statusMachine();
    await forceCreatePage({ machine_id: other.id, slug: 'taken', include_new: true });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).put(statusSettings(workspace, machine) + '/status-page', statusPayload({ slug: 'taken' }))).assertSessionHasErrors('slug');
    (await actingAs(owner).put(statusSettings(workspace, machine) + '/status-page', statusPayload({ slug: 'Not OK!' }))).assertSessionHasErrors('slug');
});

test('uptime counts the snapshots each service was running in', async () => {
    const [, machine] = await statusMachine();
    const page = await forceCreatePage({ machine_id: machine.id, slug: 'up', enabled: true, include_new: true });
    const yesterday = now().subDay();

    await page.recordSnapshot(['docker:aaa'], yesterday);
    await page.recordSnapshot(['docker:aaa'], yesterday);
    await page.recordSnapshot(['docker:aaa', 'docker:bbb'], yesterday);
    await page.recordSnapshot(['docker:aaa', 'docker:bbb'], yesterday);
    await page.recordSnapshot(['docker:aaa', 'docker:bbb']);
    await page.recordSnapshot(['docker:bbb']);
    await page.recordSnapshot(['docker:bbb']);
    await page.recordSnapshot(['docker:aaa', 'docker:bbb']);

    const components = await componentsByKey(await freshPage(page));
    const uptime = (key: string) => components[key].uptime as { percent: number | null; days: (number | null)[] };

    expect(uptime('docker:aaa').days.slice(-2)).toEqual([100, 50]);
    expect(uptime('docker:aaa').percent).toBe(75);
    expect(uptime('docker:bbb').days.slice(-2)).toEqual([100, 100]);
    expect(uptime('docker:bbb').days[0]).toBeNull();
});

test('a page that is not turned on is not served', async () => {
    const [, machine] = await statusMachine();
    await forceCreatePage({ machine_id: machine.id, slug: 'off', enabled: false, include_new: true });

    (await get('/status/off')).assertNotFound();
});

test('monitors on the machine lead the page, with their own uptime and incidents', async () => {
    const [workspace, machine] = await statusMachine();
    const owner = await ownerOf(workspace);
    const make = async (attrs: Bag) => (await workspace.monitors().create({ machine_id: machine.id, type: 'http', interval_seconds: 60, timeout_seconds: 10, alerts: true, ...attrs })) as Monitor;
    const shop = await make({ name: 'Shop', url: 'https://shop.example.com/', status: 'down', last_response_ms: 120 });
    const api = await make({ name: 'API', url: 'https://api.example.com/', status: 'up', last_response_ms: 87 });
    await make({ name: 'Old', url: 'https://old.example.com/', status: 'up', paused: true });
    const hidden = await make({ name: 'Internal', url: 'https://int.example.com/', status: 'up' });
    api.recordDay(true, 80);
    api.recordDay(false, null);
    await api.save();
    await shop.incidents().create({ started_at: now().subMinutes(3), cause: 'Returned 502.' });
    await api.incidents().create({ started_at: now().subDays(2), resolved_at: now().subDays(2).addMinutes(5), cause: 'Timed out' });
    await api.incidents().create({ started_at: now().subDays(20), resolved_at: now().subDays(20).addMinute(), cause: 'Old one' });

    (await actingAs(owner).get(statusSettings(workspace, machine) + '/settings')).assertInertia((page) => page.has('statusPage.monitors', 3).where('statusPage.monitors.0.key', 'monitor:' + api.id));

    (
        await actingAs(owner).put(
            statusSettings(workspace, machine) + '/status-page',
            statusPayload({
                services: [
                    { key: 'docker:aaa', shown: true, label: null },
                    { key: 'docker:bbb', shown: false, label: null },
                    { key: 'systemd:nginx.service', shown: false, label: null },
                    { key: 'monitor:' + shop.id, shown: true, label: 'Storefront' },
                    { key: 'monitor:' + hidden.id, shown: false, label: null },
                ],
            }),
        )
    ).assertSessionHasNoErrors();

    await Auth.logout();
    (await get('/status/web-one')).assertInertia((page) =>
        page
            .where('status.overall.label', 'Partial outage')
            .where('status.sections.0.name', 'Websites')
            .where('status.sections.0.components.0.label', 'API')
            .where('status.sections.0.components.0.responseMs', 87)
            .where('status.sections.0.components.0.uptime.percent', 50)
            .where('status.sections.0.components.1.label', 'Storefront')
            .where('status.sections.0.components.1.status', 'down')
            .where('status.sections.0.components.1.responseMs', null)
            .has('status.sections.0.components', 2)
            .where('status.sections.1.name', 'Services')
            .has('status.incidents', 2)
            .where('status.incidents.0.label', 'Storefront')
            .where('status.incidents.0.resolvedAt', null)
            .where('status.incidents.1.seconds', 300),
    );

    await shop.update({ status: 'up' });
    await machine.forceFill({ last_seen_at: now().subHour() }).save();
    (await getJson('/status/web-one/status.json'))
        .assertJsonPath('status.label', 'All systems operational')
        .assertJsonPath('components.0.response_ms', 87)
        .assertJsonPath('incidents.0.name', 'Storefront');
});

test('a Scale workspace gets one status page with a section for each machine', async () => {
    const [workspace, web] = await statusMachine(Plan.Business);
    const owner = await ownerOf(workspace);
    const db = await MachineFactory.new().for(workspace).create({ name: 'Database' });
    await db
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: { scanned_at: now().getTimestamp(), services: [{ key: 'docker:ccc', name: 'postgres', kind: 'database', manager: 'docker', status: 'running', ports: [], confidence: 90 }], listeners: [] },
        })
        .save();

    (await actingAs(owner).put(statusSettings(workspace, web) + '/status-page', statusPayload({ enabled: false }))).assertSessionHasNoErrors();

    const settings = workspace.url() + '/settings/status-page';
    (await actingAs(owner).get(settings)).assertOk().assertInertia((page) => page.component('workspace/settings/StatusPage').where('planAllows', true).has('machines', 2));
    (await actingAs(owner).put(settings, fleetPayload())).assertSessionHasNoErrors();

    await Auth.logout();
    (await get('/status/acme')).assertOk().assertInertia((page) =>
        page
            .component('status/Show')
            .where('status.title', 'Acme status')
            .where('status.overall.label', 'Partial outage')
            .has('status.sections', 2)
            .where('status.sections.0.name', 'Database')
            .where('status.sections.0.components.0.label', 'Server')
            .where('status.sections.1.name', 'Web One')
            .has('status.sections.1.components', 2)
            .where('status.sections.1.components.0.label', 'Analytics'),
    );

    (await getJson('/status/acme/status.json')).assertOk().assertJsonCount(3, 'components');
    (await get('/status/acme/badge.svg')).assertOk().assertSee('partial outage', false);

    (await actingAs(owner).put(settings, fleetPayload({ machines: [db.id] }))).assertSessionHasNoErrors();
    await Auth.logout();
    (await get('/status/acme')).assertInertia((page) => page.has('status.sections', 1).where('status.overall.label', 'All systems operational'));
});

test('the fleet page is Scale only, and shares addresses with machine pages', async () => {
    const [workspace, machine] = await statusMachine(Plan.Pro);
    const owner = await ownerOf(workspace);
    const settings = workspace.url() + '/settings/status-page';

    (await actingAs(owner).put(settings, fleetPayload())).assertSessionHasErrors('enabled');

    (await actingAs(owner).put(statusSettings(workspace, machine) + '/status-page', statusPayload({ slug: 'taken' }))).assertSessionHasNoErrors();
    (await actingAs(owner).put(settings, fleetPayload({ enabled: false, slug: 'taken' }))).assertSessionHasErrors('slug');
    (await actingAs(owner).put(settings, fleetPayload({ enabled: false, slug: 'fleet' }))).assertSessionHasNoErrors();
    (await actingAs(owner).put(statusSettings(workspace, machine) + '/status-page', statusPayload({ slug: 'fleet' }))).assertSessionHasErrors('slug');

    (await get('/status/fleet')).assertNotFound();
});

test('machines on a live fleet page have their uptime counted', async () => {
    const [workspace, machine] = await statusMachine(Plan.Business);
    expect(await StatusPage.recordingFor(machine)).toBeNull();

    await newFleet(workspace);

    const page = await StatusPage.recordingFor((await machine.fresh())!);
    expect(page).not.toBeNull();
    expect(page!.exists).toBe(true);
    expect(page!.enabled).toBe(false);
});

test('the fleet headline counts services, not machines', () => {
    const machine = (status: string, components: string[]) => ({ status, label: '', components });

    expect(FleetStatusReport.overall([machine('down', ['operational', 'operational', 'down'])]).label).toBe('Partial outage');
    expect(FleetStatusReport.overall([machine('down', ['down']), machine('down', ['down'])]).label).toBe('Major outage');
    expect(FleetStatusReport.overall([machine('operational', ['operational']), machine('unknown', [])]).label).toBe('Some servers aren’t reporting');
    expect(FleetStatusReport.overall([machine('unknown', [])]).status).toBe('unknown');
});

test('the monitors page points to the fleet status page', async () => {
    const [workspace] = await statusMachine(Plan.Business);
    await newFleet(workspace);

    (await actingAs(await ownerOf(workspace)).get(workspace.url() + '/monitors')).assertInertia((page) =>
        page.where('statusPage.live', true).where('statusPage.url', String(readConfig('app.url') ?? '').replace(/\/+$/, '') + '/status/acme'),
    );
});

test('a public page has a link preview with a picture of its status; a private one has none', async () => {
    const [workspace, machine] = await statusMachine();
    const owner = await ownerOf(workspace);
    await actingAs(owner).put(statusSettings(workspace, machine) + '/status-page', statusPayload());
    await Auth.logout();

    const html = (await get('/status/web-one')).assertOk().getContent();
    expect(html).toContain('<meta property="og:title" content="Acme status · Partial outage">');
    expect(html).toContain('<meta name="theme-color" content="#e5484d">');
    const image = /og:image" content="([^"]+)"/.exec(html)!;
    expect(image[1]).toContain('/status/web-one/og.png?v=');

    const decoded = image[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    (await get(decoded)).assertOk().assertHeader('Content-Type', 'image/png');

    await actingAs(owner).put(statusSettings(workspace, machine) + '/status-page', statusPayload({ public: false }));
    expect((await get('/status/web-one')).getContent()).not.toContain('og:title');
    (await get('/status/web-one/og.png')).assertNotFound();
});

test('a public page gives Discord a component embed with each service; a private one gives none', async () => {
    const [workspace, machine] = await statusMachine();
    const owner = await ownerOf(workspace);
    await actingAs(owner).put(statusSettings(workspace, machine) + '/status-page', statusPayload());
    await Auth.logout();

    const html = (await get('/status/web-one')).assertOk().getContent();
    const match = /<script id="discord:component-embed" type="application\/json">([\s\S]+?)<\/script>/.exec(html);
    expect(match).not.toBeNull();
    expect(Buffer.byteLength(match![1])).toBeLessThanOrEqual(3000);

    const container = (JSON.parse(match![1]) as { component: Bag }).component as { type: number; accent_color: number; components: Bag[] };
    const text = [
        ...container.components.map((c) => c.content),
        ...container.components.map((c) => (Array.isArray(c.components) ? (c.components[0] as Bag | undefined)?.content : undefined)),
    ]
        .filter((v) => v !== undefined && v !== null && v !== '')
        .join('\n');
    expect(container.type).toBe(17);
    expect(container.accent_color).toBe(parseInt('e5484d', 16));
    expect(container.components[0].accessory).toMatchObject({ type: 2, style: 5, label: 'Open status page' });
    expect(text).toContain('Acme status');
    expect(text).toContain('🔴 **Partial outage**');
    expect(text).toContain('🟢 Analytics');

    await actingAs(owner).put(statusSettings(workspace, machine) + '/status-page', statusPayload({ public: false }));
    expect((await get('/status/web-one')).getContent()).not.toContain('discord:component-embed');
});

test('the Discord embed stays under its size limit however many services there are, and says how many it left out', () => {
    const component = (i: number) => ({ key: `docker:${i}`, label: `A long service name number ${i} [beta] *`, status: 'operational', group: null, uptime: { percent: 99.95, days: [] } });
    const report = {
        title: 'Acme </script> status',
        overall: { status: 'operational', label: 'All systems operational' },
        notice: null,
        uptimePercent: 99.9,
        updatedAt: now().toIso8601String(),
        sections: [{ name: 'Everything', components: Array.from({ length: 120 }, (_, i) => component(i + 1)) }],
    } as unknown as Report;

    const json = StatusDiscordEmbed.encode(StatusDiscordEmbed.payload(report, 'https://status.acme.dev', '#1fa382'));

    expect(Buffer.byteLength(json)).toBeLessThanOrEqual(3000);
    expect(json).not.toContain('</script>');
    expect(json).toMatch(/and \d+ more on the page/);
    expect(json).toContain('\\\\[beta\\\\] \\\\*');
});

test('a service missing from one snapshot, as in a planned restart, doesn’t lose uptime; missing from two does', async () => {
    const [, machine] = await statusMachine();
    const page = await forceCreatePage({ machine_id: machine.id, slug: 'blip', enabled: true, include_new: true });

    await page.recordSnapshot(['docker:aaa', 'docker:bbb']);
    await page.recordSnapshot(['docker:bbb']);
    await page.recordSnapshot(['docker:aaa']);
    await page.recordSnapshot(['docker:aaa']);
    await page.recordSnapshot(['docker:aaa', 'docker:bbb']);

    const components = await componentsByKey(await freshPage(page));

    expect((components['docker:aaa'].uptime as Bag).percent).toBe(100);
    expect((components['docker:bbb'].uptime as Bag).percent).toBe(60);
});

test('a service the last scan caught restarting shows as operational when it has reported running since, unless it keeps crashing', async () => {
    const [, machine] = await statusMachine();
    const inventory = machine.inventory as { services: Bag[] };
    inventory.services[0].status = 'restarting';
    await machine.forceFill({ inventory }).save();
    const page = await forceCreatePage({ machine_id: machine.id, slug: 'worker', enabled: true, include_new: true });
    const status = async () => {
        const fresh = await freshPage(page);
        await fresh.load('machine');

        return (await componentsByKey(fresh))['docker:aaa'].status;
    };

    expect(await status()).toBe(StatusReport.DEGRADED);

    await machine.forceFill({ service_stats: { 'docker:aaa': { cpu: 0.1, at: now().getTimestamp() } } }).save();
    expect(await status()).toBe(StatusReport.OPERATIONAL);

    await machine.forceFill({ alert_state: { services: { looping: { 'docker:aaa': now().getTimestamp() } } } }).save();
    expect(await status()).toBe(StatusReport.DEGRADED);
});

test('a workspace with no machines can show a site hosted elsewhere on its status page', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const owner = await ownerOf(workspace);
    const make = async (attrs: Bag) => (await workspace.monitors().create({ type: 'http', interval_seconds: 60, timeout_seconds: 10, alerts: true, status: 'up', ...attrs })) as Monitor;
    const site = await make({ name: 'Website', url: 'https://www.example.com/', last_response_ms: 140 });
    await make({ name: 'Staging', url: 'https://staging.example.com/' });
    site.recordDay(true, 140);
    await site.save();
    await site.incidents().create({ started_at: now().subDay(), resolved_at: now().subDay().addMinutes(4), cause: 'Returned 502.' });

    const settings = workspace.url() + '/settings/status-page';
    (await actingAs(owner).get(settings)).assertInertia((page) => page.has('machines', 0).has('monitors', 2).where('monitors.1.target', 'https://www.example.com/'));
    (await actingAs(owner).put(settings, fleetPayload({ monitors: [site.id] }))).assertSessionHasNoErrors();

    await Auth.logout();
    (await get('/status/acme')).assertOk().assertInertia((page) =>
        page
            .where('status.overall.label', 'All systems operational')
            .has('status.sections', 1)
            .where('status.sections.0.name', null)
            .has('status.sections.0.components', 1)
            .where('status.sections.0.components.0.label', 'Website')
            .where('status.sections.0.components.0.responseMs', 140)
            .where('status.sections.0.components.0.uptime.percent', 100)
            .has('status.incidents', 1)
            .where('status.incidents.0.seconds', 240),
    );

    await site.update({ status: 'down' });
    (await getJson('/status/acme/status.json')).assertJsonPath('status.label', 'Major outage');
});

test('only the workspace’s own monitors on no machine can go on its status page', async () => {
    const [workspace, machine] = await statusMachine(Plan.Business);
    const owner = await ownerOf(workspace);
    const onMachine = (await workspace.monitors().create({ machine_id: machine.id, name: 'API', type: 'http', url: 'https://api.example.com/', interval_seconds: 60, timeout_seconds: 10 })) as Monitor;
    const elsewhere = (await (await WorkspaceFactory.new().create()).monitors().create({ name: 'Theirs', type: 'http', url: 'https://theirs.example.com/', interval_seconds: 60, timeout_seconds: 10 })) as Monitor;
    const settings = workspace.url() + '/settings/status-page';

    (await actingAs(owner).put(settings, fleetPayload({ monitors: [onMachine.id] }))).assertSessionHasErrors('monitors.0');
    (await actingAs(owner).put(settings, fleetPayload({ monitors: [elsewhere.id] }))).assertSessionHasErrors('monitors.0');
});

test('a new status page starts empty, and machines on the fleet page show as themselves until services are picked', async () => {
    const [workspace, web] = await statusMachine(Plan.Business);
    const draft = await StatusPage.draftFor(web);
    expect(draft.include_new).toBe(false);
    expect(await new StatusReport(draft).services()).toEqual([]);

    await forceCreatePage({ machine_id: web.id, slug: 'web-one', enabled: false, include_new: false });
    const db = await MachineFactory.new().for(workspace).create({ name: 'Database' });
    await db
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: { services: [{ key: 'docker:ccc', name: 'postgres', kind: 'database', manager: 'docker', status: 'running', ports: [], confidence: 90 }], listeners: [] },
        })
        .save();
    const fleet = await newFleet(workspace, { show_uptime: false });

    expect(await fleetSections(fleet)).toEqual([
        ['Database', ['Server']],
        ['Web One', ['Server']],
    ]);
});

test('services nobody picked that are switched off stay off the page, but a crash still shows', async () => {
    const [, machine] = await statusMachine();
    const inventory = machine.inventory as { services: Bag[] };
    inventory.services.push({ key: 'docker:old', name: 'old-worker', kind: 'app', manager: 'docker', status: 'stopped', ports: [], confidence: 90 });
    inventory.services.push({ key: 'docker:was', name: 'queue', kind: 'app', manager: 'docker', status: 'stopped', ports: [], confidence: 90 });
    inventory.services.push({ key: 'docker:mine', name: 'picked', kind: 'app', manager: 'docker', status: 'stopped', ports: [], confidence: 90 });
    await machine.forceFill({ inventory }).save();
    const page = await forceCreatePage({ machine_id: machine.id, slug: 'web-one', enabled: true, include_new: true, services: { 'docker:mine': { shown: true, label: null } } });
    await page.recordSnapshot(['docker:aaa', 'docker:was']);
    await page.save();

    const statuses = Object.fromEntries((await new StatusReport(await freshPage(page)).services()).map((s) => [s.key, s.status]));

    expect(statuses).not.toHaveProperty(['docker:old']);
    expect(statuses['docker:was']).toBe(StatusReport.DOWN);
    expect(statuses['docker:mine']).toBe(StatusReport.DOWN);
    expect(statuses['systemd:nginx.service']).toBe(StatusReport.DOWN);
});

test('a service can show on the page only while there’s a problem', async () => {
    const [workspace, machine] = await statusMachine();
    const owner = await ownerOf(workspace);

    (
        await actingAs(owner).put(
            statusSettings(workspace, machine) + '/status-page',
            statusPayload({
                include_new: false,
                services: [
                    { key: 'docker:aaa', shown: true, quiet: true, label: 'App' },
                    { key: 'systemd:nginx.service', shown: true, quiet: true, label: 'Web' },
                    { key: 'docker:bbb', shown: true, label: 'Database' },
                ],
            }),
        )
    ).assertSessionHasNoErrors();

    const page = (await (await machine.fresh())!.related<StatusPage | null>('statusPage'))!;
    const services = page.services as Record<string, Bag>;
    expect(services['docker:aaa']).toEqual({ shown: true, label: 'App', quiet: true });
    expect(Object.keys(services['docker:aaa'])).toEqual(['shown', 'label', 'quiet']);
    expect(services['docker:bbb']).toEqual({ shown: true, label: 'Database' });

    expect((await new StatusReport(page).services()).map((s) => s.label)).toEqual(['Database', 'Web']);

    (await actingAs(owner).get(statusSettings(workspace, machine) + '/settings/status')).assertInertia((p) => p.where('statusPage.services.0.quiet', true).where('statusPage.services.1.quiet', false));
});

test('the fleet page follows tags, shows new machines as chosen, and takes a layout of its own', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const owner = await ownerOf(workspace);
    const london = (await Tag.query().forceCreate({ name: 'London', key: 'london', workspace_id: workspace.id })) as Tag;
    const a = await statusFleetMachine(workspace, 'lon-1', { 'docker:game': 'game-1', 'docker:web': 'web' });
    const b = await statusFleetMachine(workspace, 'lon-2', { 'docker:game': 'game-2' });
    const c = await statusFleetMachine(workspace, 'nyc-1', { 'docker:game': 'game-3' });
    await a.tags().attach(london.id);

    const settings = workspace.url() + '/settings/status-page';
    (await actingAs(owner).put(settings, fleetPayload({ machines: [c.id], tags: [london.id] }))).assertSessionHasNoErrors();
    const page = (await workspace.fleetStatusPage().sole()) as WorkspaceStatusPage;

    expect(await fleetSections(page)).toEqual([
        ['lon-1', ['Server']],
        ['nyc-1', ['Server']],
    ]);

    await b.tags().attach(london.id);
    expect((await fleetSections(page)).map((s) => s[0])).toEqual(['lon-1', 'lon-2', 'nyc-1']);

    (await actingAs(owner).put(settings, fleetPayload({ machines: [c.id], tags: [london.id], new_machines: 'services' }))).assertSessionHasNoErrors();
    expect(await fleetSections(page)).toEqual([
        ['lon-1', ['Game', 'Web']],
        ['lon-2', ['Game']],
        ['nyc-1', ['Game']],
    ]);

    (
        await actingAs(owner).put(
            settings,
            fleetPayload({
                machines: [c.id],
                tags: [london.id],
                new_machines: 'services',
                layout: {
                    sections: [{ name: 'Game nodes · London', components: [`${a.id}:docker:game`, `${b.id}:docker:game`] }],
                    headings: { [String(c.id)]: 'New York', [String(a.id)]: '' },
                    order: [c.id, a.id],
                },
            }),
        )
    ).assertSessionHasNoErrors();

    expect(((await page.fresh())! as WorkspaceStatusPage).layout).toEqual({
        sections: [{ name: 'Game nodes · London', components: [`${a.id}:docker:game`, `${b.id}:docker:game`] }],
        headings: { [String(c.id)]: 'New York' },
        order: [c.id, a.id],
    });
    expect(await fleetSections(page)).toEqual([
        ['Game nodes · London', ['Game (lon-1)', 'Game (lon-2)']],
        ['New York', ['Game']],
        ['lon-1', ['Web']],
    ]);

    (await actingAs(owner).get(settings)).assertInertia((p) => p.where('page.newMachines', 'services').where('page.tags', [london.id]).has('components', 4).where('tags.0.name', 'London').has('tags', 1));
});

test('a machine page takes a page title, an icon and a favicon of its own', async () => {
    Storage.fake('public');
    const [workspace, machine] = await statusMachine();
    const owner = await ownerOf(workspace);
    const settings = statusSettings(workspace, machine);

    (await actingAs(owner).call('POST', settings + '/status-page/icon', {}, {}, { icon: UploadedFile.fake().image('icon.png', 128, 128) })).assertRedirect().assertSessionHasNoErrors();
    let page = (await (await machine.fresh())!.related<StatusPage | null>('statusPage'))!;
    expect(page).not.toBeNull();
    expect(page.enabled).toBe(false);
    expect(page.icon_path).not.toBeNull();
    Storage.disk('public').assertExists(page.icon_path!);

    (await actingAs(owner).call('POST', settings + '/status-page/favicon', {}, {}, { favicon: UploadedFile.fake().create('favicon.ico', 4, 'image/x-icon') })).assertSessionHasNoErrors();
    (await actingAs(owner).call('POST', settings + '/status-page/favicon', {}, {}, { favicon: UploadedFile.fake().create('evil.svg', 1, 'image/svg+xml') })).assertSessionHasErrors('favicon');
    (await actingAs(owner).call('POST', settings + '/status-page/banner', {}, {}, { banner: UploadedFile.fake().image('b.png') })).assertNotFound();

    (await actingAs(owner).put(settings + '/status-page', statusPayload({ page_title: 'Acme | Status' }))).assertSessionHasNoErrors();
    page = (await page.refresh()) as StatusPage;

    await Auth.logout();
    const response = (await get('/status/web-one'))
        .assertOk()
        .assertInertia((p) => p.where('status.title', 'Acme status').where('pageTitle', 'Acme | Status').where('statusBrand.logoUrl', page.iconUrl()).where('favicon', page.faviconUrl()));
    const content = response.getContent();
    expect(content).toContain('<link rel="icon" href="' + page.faviconUrl() + '">');
    expect(content).not.toContain('/favicon.png');
    expect(content).toContain('<meta property="og:title" content="Acme | Status · Partial outage">');

    (await actingAs(owner).delete(settings + '/status-page/icon')).assertRedirect();
    (await actingAs(owner).delete(settings + '/status-page/favicon')).assertRedirect();
    Storage.disk('public').assertMissing(page.icon_path!);
    Storage.disk('public').assertMissing(page.favicon_path!);
    await Auth.logout();
    (await get('/status/web-one')).assertInertia((p) => p.where('statusBrand.logoUrl', null).where('favicon', null));
});

test('the fleet page takes a page title, an icon and a favicon, for people who can manage machines', async () => {
    Storage.fake('public');
    const [workspace] = await statusMachine(Plan.Business);
    const owner = await ownerOf(workspace);
    const settings = workspace.url() + '/settings/status-page';

    (await actingAs(owner).call('POST', settings + '/favicon', {}, {}, { favicon: UploadedFile.fake().image('favicon.png', 64, 64) })).assertSessionHasNoErrors();
    (await actingAs(owner).put(settings, fleetPayload({ page_title: 'Acme uptime' }))).assertSessionHasNoErrors();

    const page = (await (await workspace.fresh())!.related<WorkspaceStatusPage | null>('fleetStatusPage'))!;
    expect(page.page_title).toBe('Acme uptime');
    expect(page.favicon_path).not.toBeNull();

    (await actingAs(owner).get(settings)).assertInertia((p) => p.where('page.pageTitle', 'Acme uptime').where('page.faviconUrl', page.faviconUrl()).where('page.iconUrl', null));

    const member = await UserFactory.new().create();
    await workspace.members().attach(member.id, { role: 'viewer' });
    (await actingAs(member).call('POST', settings + '/icon', {}, {}, { icon: UploadedFile.fake().image('icon.png') })).assertForbidden();

    const path = page.favicon_path!;
    await page.delete();
    Storage.disk('public').assertMissing(path);
});
