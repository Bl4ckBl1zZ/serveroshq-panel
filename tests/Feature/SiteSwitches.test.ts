/** tests/Feature/SiteSwitchesTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { Hash } from '@/server/laravel/hash';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { SiteSwitches } from '@/server/support/Deploys/SiteSwitches';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, withoutDefer, matchArray } from '@tests/harness';
import { fakeGateway } from './AppsDeploy.helpers';

type Bag = Record<string, unknown>;

beforeEach(() => {
    fakeGateway();
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\DeployTools'] });
    withoutDefer();
});

async function siteApp(domains: string[] = ['shop.example.com'], daemon = '0.1.1-pre.46'): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: daemon }).save();
    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: '1'.repeat(40), port: 3000, domains } },
    });

    return [workspace, machine, workspace.url()];
}

const siteJobs = (machine: Machine): Promise<DaemonJob[]> => DaemonJob.query().where('machine_id', machine.id).where('kind', 'site_options').orderBy('created_at').get();

async function finishSiteJob(machine: Machine): Promise<void> {
    for (const job of await siteJobs(machine)) await job.forceFill({ state: 'succeeded' }).save();
}

const optionsOf = (job: DaemonJob): Bag => ((job.command as Bag).job as Bag).options as Bag;
const last = async (machine: Machine): Promise<DaemonJob> => (await siteJobs(machine)).at(-1)!;
async function sole(machine: Machine): Promise<DaemonJob> {
    const jobs = await siteJobs(machine);
    expect(jobs).toHaveLength(1);

    return jobs[0];
}
const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

test('a maintenance page goes up at once, without a redeploy', async () => {
    const [workspace, machine, base] = await siteApp();

    (await actingAs(await ownerOf(workspace)).putJson(base + `/machines/${machine.id}/apps/shop/site`, { maintenance: true }))
        .assertStatus(202)
        .assertJsonPath('site.maintenance', true)
        .assertJsonPath('site.password', false);

    const job = await sole(machine);
    expect(job.service).toBe('shop');
    expect((job.command as Bag).job).toEqual({ type: 'site_options', service: 'shop', options: { maintenance: true, www_redirect: false } });
    expect(await DaemonJob.query().where('kind', 'deploy').count()).toBe(1);
    expect((await ActivityLine.describe(await Activity.query().where('action', 'app.site').sole(), false)).verb).toBe('put up the maintenance page for');

    await finishSiteJob(machine);
    (await actingAs(await ownerOf(workspace)).putJson(base + `/machines/${machine.id}/apps/shop/site`, { maintenance: false, maintenance_page: '<h1>Back at 5</h1>' })).assertStatus(202);
    expect(optionsOf(await last(machine))).toEqual({ maintenance: false, www_redirect: false, maintenance_html: '<h1>Back at 5</h1>' });
});

test('the password only ever leaves as a hash and is never shown', async () => {
    const [workspace, machine, base] = await siteApp();
    const owner = await ownerOf(workspace);
    const url = base + `/machines/${machine.id}/apps/shop/site`;

    (await actingAs(owner).putJson(url, { password_protect: true })).assertStatus(422).assertJsonValidationErrors('password');
    (await actingAs(owner).putJson(url, { password_protect: true, username: 'staff', password: 'short' })).assertStatus(422).assertJsonValidationErrors('password');

    const response = (await actingAs(owner).putJson(url, { password_protect: true, username: 'staff', password: 'correct horse' }))
        .assertStatus(202)
        .assertJsonPath('site.password', true)
        .assertJsonPath('site.user', 'staff');
    expect(response.getContent()).not.toContain('correct horse');
    expect(response.getContent()).not.toContain('$2y$');

    const auth = optionsOf(await sole(machine)).basic_auth as { user: string; hash: string };
    expect(auth.user).toBe('staff');
    expect(Hash.checkSync('correct horse', auth.hash)).toBe(true);
    expect(JSON.stringify((await machine.fresh())!.app_settings)).not.toContain('correct horse');

    // Other changes keep the password; turning it off drops the hash.
    await finishSiteJob(machine);
    (await actingAs(owner).putJson(url, { www_redirect: true })).assertStatus(202);
    expect((optionsOf(await last(machine)).basic_auth as Bag).hash).toBe(auth.hash);

    await finishSiteJob(machine);
    (await actingAs(owner).putJson(url, { password_protect: false })).assertStatus(202);
    expect(optionsOf(await last(machine))).not.toHaveProperty('basic_auth');
    expect((((await machine.fresh())!.app_settings as Record<string, Bag>).shop.site as Bag).hash).toBeNull();
});

test('redirects only take plain paths and addresses', async () => {
    const [workspace, machine, base] = await siteApp();
    const owner = await ownerOf(workspace);
    const url = base + `/machines/${machine.id}/apps/shop/site`;

    for (const redirect of [
        { from: 'old', to: '/new' },
        { from: '/a b', to: '/new' },
        { from: '/a;b', to: '/new' },
        { from: '/.well-known/acme-challenge/x', to: '/new' },
        { from: '/../etc', to: '/new' },
        { from: '/old', to: '//evil.example' },
        { from: '/old', to: '/new$1' },
        { from: '/old', to: '/new%20x' },
        { from: '/old', to: '/new{uri}' },
        { from: '/old', to: 'javascript:alert(1)' },
    ]) {
        (await actingAs(owner).putJson(url, { redirects: [redirect] })).assertStatus(422);
    }
    (await actingAs(owner).putJson(url, { redirects: [{ from: '/a', to: '/b' }, { from: '/a', to: '/c' }] })).assertStatus(422);
    expect(await siteJobs(machine)).toHaveLength(0);

    (
        await actingAs(owner).putJson(url, {
            redirects: [
                { from: '/old-pricing', to: '/pricing' },
                { from: '/docs', to: 'https://docs.example.com/start?ref=site', permanent: false },
            ],
        })
    )
        .assertStatus(202)
        .assertJsonCount(2, 'site.redirects');
    expect(optionsOf(await sole(machine)).redirects).toEqual([
        { from: '/old-pricing', to: '/pricing', permanent: true },
        { from: '/docs', to: 'https://docs.example.com/start?ref=site', permanent: false },
    ]);
});

test('site switches need a domain, a new enough daemon and one change at a time', async () => {
    let [workspace, machine, base] = await siteApp([]);
    (await actingAs(await ownerOf(workspace)).putJson(base + `/machines/${machine.id}/apps/shop/site`, { maintenance: true })).assertStatus(422).assertJsonValidationErrors('domain');

    [workspace, machine, base] = await siteApp(undefined, '0.1.1-pre.45');
    (await actingAs(await ownerOf(workspace)).putJson(base + `/machines/${machine.id}/apps/shop/site`, { maintenance: true }))
        .assertStatus(409)
        .assertJsonPath('error', (e: string) => e.includes('too old'));

    [workspace, machine, base] = await siteApp();
    const owner = await ownerOf(workspace);
    (await actingAs(owner).putJson(base + `/machines/${machine.id}/apps/shop/site`, { maintenance: true })).assertStatus(202);
    (await actingAs(owner).putJson(base + `/machines/${machine.id}/apps/shop/site`, { maintenance: false }))
        .assertStatus(409)
        .assertJsonPath('error', (e: string) => e.includes('still being applied'));
    await finishSiteJob(machine);
    (await actingAs(owner).putJson(base + `/machines/${machine.id}/apps/shop/site`, { maintenance: true })).assertStatus(422).assertJsonValidationErrors('site');
});

test('only people who manage machines can change a site', async () => {
    const [workspace, machine, base] = await siteApp();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    (await actingAs(viewer).putJson(base + `/machines/${machine.id}/apps/shop/site`, { maintenance: true })).assertForbidden();
    expect(await siteJobs(machine)).toHaveLength(0);
});

test('the app page shows the switches and the www name, never the hash', async () => {
    const [workspace, machine, base] = await siteApp(['www.example.com']);
    (await actingAs(await ownerOf(workspace)).putJson(base + `/machines/${machine.id}/apps/shop/site`, { www_redirect: true, password_protect: true, password: 'correct horse' })).assertStatus(202);

    const props = await SiteSwitches.props((await machine.fresh())!, 'shop', ['www.example.com']);
    expect(props).toMatchObject({ wwwRedirect: true, wwwName: 'example.com', domain: 'www.example.com', password: true, user: 'admin', supported: true });
    expect((props.job as Bag).state).toBe('queued');
    expect(JSON.stringify(props)).not.toContain('$2y$');
});

test('update_site_settings sets the switches through MCP', async () => {
    const [workspace, machine] = await siteApp();
    const key = await mcpKey(workspace);

    const result = await mcpCall(workspace, key, 'update_site_settings', { machine: 'web-1', app: 'shop', maintenance: true, redirects: [{ from: '/old', to: '/new' }] });
    expect(result.error, result.text).toBe(false);
    matchArray((result.data as Bag).site, { maintenance: true, redirects: [{ from: '/old', to: '/new', permanent: true }] });
    const jobs = await siteJobs(machine);
    expect(jobs).toHaveLength(1);
    expect(((jobs[0].command as Bag).job as Bag & { options: Bag }).options.maintenance).toBe(true);

    await finishSiteJob(machine);
    const refused = await mcpCall(workspace, key, 'update_site_settings', { machine: 'web-1', app: 'shop', redirects: [{ from: 'nope', to: '/new' }] });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain('exact path');

    const nothing = await mcpCall(workspace, key, 'update_site_settings', { machine: 'web-1', app: 'shop' });
    expect(nothing.error).toBe(true);
    expect(nothing.text).toContain('Say what to change');
});
