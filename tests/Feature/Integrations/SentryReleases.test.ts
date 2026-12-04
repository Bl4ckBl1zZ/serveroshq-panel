/** tests/Feature/Integrations/SentryReleasesTest.php */
import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import { IntegrationApp } from '@/server/models/IntegrationApp';
import { IntegrationEvent } from '@/server/models/IntegrationEvent';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { IncidentRouter } from '@/server/support/Integrations/Incidents/IncidentRouter';
import { SentryReleases } from '@/server/support/Integrations/Sentry/SentryReleases';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, travel } from '@tests/harness';
import { FakeSentry } from '@tests/Support/FakeSentry';
import { deferredOnly } from './devnet.helpers';

type Row = Record<string, unknown>;

const SN_OLD = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SN_NEW = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const owner = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;
const releases = (): SentryReleases => app.make<SentryReleases>(SentryReleases.phpClass, () => new SentryReleases());

beforeEach(() => {
    app.instance('sleep', { usleep: () => undefined });
});

async function snAccount(workspace: Workspace): Promise<Integration> {
    const credentials = { token: FakeSentry.TOKEN, organization: 'acme' };

    return workspace.integrations().create({
        provider: 'sentry',
        label: 'Acme',
        credentials,
        fingerprint: Integration.fingerprintOf('sentry', credentials),
        meta: { organization: 'Acme', slug: 'acme', organization_url: 'https://acme.sentry.io', region_url: 'https://us.sentry.io', projects: 2 },
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
}

async function snShop(): Promise<[Workspace, Machine]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', environment: 'production' });
    await machine.forceFill({ uid: Str.uuid(), last_seen_at: now() }).save();
    const svc = (key: string, name: string): Row => ({ key, name, kind: 'app', manager: 'docker', status: 'running', ports: [], confidence: 90, details: { managed: 'true' } });
    await machine
        .forceFill({
            inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services: [svc('docker:222222222222', '/serveros-shop-' + SN_NEW.slice(0, 12))] },
            service_stats: [],
        })
        .save();

    return [workspace, machine];
}

async function snJob(machine: Machine, kind: string, commit: string, minutesAgo = 0): Promise<DaemonJob> {
    return DaemonJob.query().create({
        id: Str.uuid(),
        machine_id: machine.id,
        kind,
        service: 'shop',
        state: 'succeeded',
        log: [],
        command: {
            job: kind === 'rollback' ? { type: 'rollback', service: 'shop', release: commit } : { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit },
        },
        result: kind === 'rollback' ? { commit: commit.slice(0, 12) } : null,
        finished_at: now().subMinutes(minutesAgo),
        created_at: now().subMinutes(minutesAgo + 1),
    });
}

async function snLink(integration: Integration, machine: Machine, project = 'api'): Promise<IntegrationApp> {
    return IntegrationApp.query().create({
        integration_id: integration.id,
        machine_id: machine.id,
        service: 'shop',
        settings: { project, project_id: project === 'api' ? '11' : '12', name: project, environment: 'production' },
    });
}

test('Sentry connects with a token and organization, through the organization’s region', async () => {
    const sentry = FakeSentry.install();
    const workspace = await WorkspaceFactory.new().create();

    (
        await actingAs(await owner(workspace))
            .from(workspace.url('/integrations'))
            .post(workspace.url('/integrations/connect/sentry'), { credentials: { token: 'sntryu_wrong0123456789abcdef', organization: 'acme' } })
    ).assertSessionHasErrors({ 'credentials.token': 'Sentry turned the token down. Check it’s copied in full and hasn’t been deleted.' });
    (await actingAs(await owner(workspace)).post(workspace.url('/integrations/connect/sentry'), { credentials: { token: FakeSentry.TOKEN, organization: 'acme' } }))
        .assertSessionHasNoErrors()
        .assertRedirect();

    const integration = await Integration.query().sole();
    expect(integration.label).toBe('Acme');
    expect(integration.meta).toEqual({ organization: 'Acme', slug: 'acme', organization_url: 'https://acme.sentry.io', region_url: 'https://us.sentry.io', projects: 2 });
    expect(String((await db().selectFrom('integrations').select('credentials').executeTakeFirst())?.credentials)).not.toContain(FakeSentry.TOKEN);
    expect(sentry.calls.map((c) => c.host)).toEqual(['sentry.io', 'sentry.io', 'us.sentry.io']);

    (await actingAs(await owner(workspace)).getJson(workspace.url(`/integrations/${integration.id}/options`)))
        .assertOk()
        .assertJsonPath('projects.0', { id: '11', slug: 'api', name: 'api', platform: 'php' })
        .assertJsonCount(2, 'projects');
    const page = await actingAs(await owner(workspace)).get(workspace.url(`/integrations/${integration.id}`));
    expect(page.inertiaProps('linkedApps')).toEqual([]);
    expect(page.inertiaProps('events')).toEqual([]);
    expect(page.inertiaProps('routing')).toBeNull();
    expect(page.getContent()).not.toContain(FakeSentry.TOKEN);
});

test('an app is linked to a Sentry project from its deploy settings, and unlinked again', async () => {
    FakeSentry.install();
    const [workspace, machine] = await snShop();
    await snJob(machine, 'deploy', SN_NEW);
    const integration = await snAccount(workspace);
    const url = workspace.url(`/machines/${machine.id}/apps/shop/sentry`);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    const other = await snAccount(await WorkspaceFactory.new().create());

    (await actingAs(viewer).putJson(url, { integration: integration.id, project: 'web' })).assertForbidden();
    (await actingAs(await owner(workspace)).putJson(url, { integration: integration.id, project: 'nope' })).assertUnprocessable().assertJsonPath('errors.project.0', 'That project isn’t in Acme.');
    (await actingAs(await owner(workspace)).putJson(url, { integration: other.id, project: 'web' })).assertUnprocessable().assertJsonValidationErrors('integration');
    (await actingAs(await owner(workspace)).putJson(url, { integration: integration.id, project: 'web' })).assertOk();

    expect((await IntegrationApp.query().sole()).settings).toEqual({ project: 'web', project_id: '12', name: 'Web app', environment: 'production' });
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'app.sentry').sole())).toBe((await owner(workspace)).name + ' linked shop to the Sentry project Web app on web-1');

    const page = await actingAs(await owner(workspace)).get(workspace.url(`/integrations/${integration.id}`));
    const linked = (page.inertiaProps('linkedApps') as Row[])[0];
    expect(linked.service).toBe('shop');
    expect(linked.project).toBe('Web app');
    expect(linked.machine).toBe('web-1');

    (await actingAs(await owner(workspace)).putJson(url, { integration: null })).assertOk();
    expect(await IntegrationApp.query().count()).toBe(0);
    expect(await Activity.query().where('action', 'app.sentry_off').count()).toBe(1);
});

test('each deploy of a linked app makes a Sentry release with its commit, a deploy and a finalized date', async () => {
    const sentry = FakeSentry.install();
    const [workspace, machine] = await snShop();
    const integration = await snAccount(workspace);
    await snLink(integration, machine);

    await releases().jobFinished(await snJob(machine, 'deploy', SN_NEW));

    expect(sentry.called()).toEqual(['POST organizations/acme/releases', 'POST organizations/acme/releases/' + SN_NEW + '/deploys', 'PUT organizations/acme/releases/' + SN_NEW]);
    expect([...new Set(sentry.calls.map((c) => c.host))]).toEqual(['us.sentry.io']);
    expect(sentry.bodyOf('POST', 'organizations/acme/releases')).toEqual({
        version: SN_NEW,
        projects: ['api'],
        ref: SN_NEW,
        commits: [{ id: SN_NEW, repository: 'acme/shop' }],
    });
    const deploy = sentry.bodyOf('POST', 'organizations/acme/releases/' + SN_NEW + '/deploys');
    expect(deploy.environment).toBe('production');
    expect(deploy.name).toBe('shop on web-1');
    expect(deploy.projects).toEqual(['api']);
    expect(sentry.releases[SN_NEW].dateReleased).not.toBeNull();

    const event = await IntegrationEvent.query().sole();
    expect(event.state).toBe('sent');
    expect((event.result as Row).url).toBe('https://acme.sentry.io/releases/' + SN_NEW + '/?project=11');

    const failed = await snJob(machine, 'deploy', SN_OLD);
    await failed.forceFill({ state: 'failed' }).save();
    await releases().jobFinished(failed);
    const other = await DaemonJob.query().create({
        id: Str.uuid(),
        machine_id: machine.id,
        kind: 'deploy',
        service: 'blog',
        state: 'succeeded',
        command: { job: { commit: SN_OLD, repo: 'https://github.com/acme/blog' } },
    });
    await releases().jobFinished(other);
    expect(await IntegrationEvent.query().count()).toBe(1);
});

test('rolling back marks the older release deployed, making it first if Sentry never had it', async () => {
    const sentry = FakeSentry.install();
    const [workspace, machine] = await snShop();
    const integration = await snAccount(workspace);
    await snLink(integration, machine);
    await releases().jobFinished(await snJob(machine, 'deploy', SN_NEW));
    sentry.calls = [];

    await releases().jobFinished(await snJob(machine, 'rollback', SN_NEW));
    expect(sentry.called()).toEqual(['GET organizations/acme/releases/' + SN_NEW, 'POST organizations/acme/releases/' + SN_NEW + '/deploys']);
    expect(sentry.releases[SN_NEW].deploys).toHaveLength(2);

    sentry.calls = [];
    await releases().jobFinished(await snJob(machine, 'rollback', SN_OLD));
    expect(sentry.called()).toEqual(['GET organizations/acme/releases/' + SN_OLD, 'POST organizations/acme/releases', 'POST organizations/acme/releases/' + SN_OLD + '/deploys']);
    expect(sentry.releases[SN_OLD].deploys).toHaveLength(1);
    expect(await IntegrationEvent.query().where('action', 'rollback').pluck('state')).toEqual(['sent', 'sent']);

    const page = await actingAs(await owner(workspace)).get(workspace.url(`/integrations/${integration.id}`));
    const event = (page.inertiaProps('events') as Row[])[0];
    expect(event.label).toBe('Rolled back to');
    expect(event.subject).toBe('shop on web-1 · aaaaaaa');
});

test('a release that fails half way is tried again without making anything twice', async () => {
    const sentry = FakeSentry.install();
    const [workspace, machine] = await snShop();
    await snLink(await snAccount(workspace), machine);

    sentry.failNext('PUT', 'organizations/acme/releases/' + SN_NEW, 503, { detail: 'Service unavailable' });
    sentry.failNext('PUT', 'organizations/acme/releases/' + SN_NEW, 503);
    sentry.failNext('PUT', 'organizations/acme/releases/' + SN_NEW, 503);
    await releases().jobFinished(await snJob(machine, 'deploy', SN_NEW));
    const event = await IntegrationEvent.query().sole();
    expect(event.state).toBe('retrying');
    expect((event.result as Row).steps).toEqual({ release: true, deploy: true });

    travel(2).minutes();
    await IncidentRouter.make().sweep();
    expect((await event.fresh())!.state).toBe('sent');
    expect(sentry.called().filter((c) => c.startsWith('POST')).length).toBe(2);
    expect(sentry.releases[SN_NEW].deploys).toHaveLength(1);
    expect(sentry.releases[SN_NEW].dateReleased).not.toBeNull();
});

test('a release Sentry won’t take commits for is made without them', async () => {
    const sentry = FakeSentry.install();
    sentry.rejectCommits = true;
    const [workspace, machine] = await snShop();
    await snLink(await snAccount(workspace), machine);

    await releases().jobFinished(await snJob(machine, 'deploy', SN_NEW));

    expect(sentry.releases[SN_NEW].commits).toEqual([]);
    expect((await IntegrationEvent.query().sole()).state).toBe('sent');
});

test('a linked app deploys with SENTRY_RELEASE set to its commit', async () => {
    const [workspace, machine] = await snShop();
    const job = { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: SN_NEW.toUpperCase(), env: { APP_ENV: 'production' } };

    expect(await SentryReleases.withRelease(machine, job)).toEqual(job);

    await snLink(await snAccount(workspace), machine);
    expect((await SentryReleases.withRelease(machine, job)).env).toEqual({ APP_ENV: 'production', SENTRY_RELEASE: SN_NEW });
    expect(await SentryReleases.withRelease(machine, { ...job, service: 'blog' })).toEqual({ ...job, service: 'blog' });
});

test('the Deploys card links each release and counts its new issues, asking Sentry at most every few minutes', async () => {
    const sentry = FakeSentry.install();
    const [workspace, machine] = await snShop();
    const integration = await snAccount(workspace);
    await snJob(machine, 'deploy', SN_OLD, 30);
    await snLink(integration, machine);
    await releases().jobFinished(await snJob(machine, 'deploy', SN_NEW));
    sentry.releases[SN_NEW].projects[0].newGroups = 3;
    sentry.calls = [];

    const props = async (): Promise<Row> => {
        const url = workspace.url(`/machines/${machine.id}/services/app:shop`);
        const page = (await actingAs(await owner(workspace)).get(url)).assertOk();

        return (await deferredOnly(await owner(workspace), url, page)).sentry as Row;
    };

    const sentryProps = await props();
    expect(sentryProps.link).toEqual({ integrationId: integration.id, account: 'Acme', project: 'api', projectId: '11', projectName: 'api', environment: 'production' });
    expect(sentryProps.accounts).toEqual([{ id: integration.id, label: 'Acme' }]);
    expect(sentryProps.releases).toEqual({ [SN_NEW]: { url: 'https://acme.sentry.io/releases/' + SN_NEW + '/?project=11', newIssues: 3 } });
    expect(sentry.called()).toEqual(['GET organizations/acme/releases/' + SN_NEW]);

    await props();
    expect(sentry.calls).toHaveLength(1);
    travel(6).minutes();
    await props();
    expect(sentry.calls).toHaveLength(2);
});
