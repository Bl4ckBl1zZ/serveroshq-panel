/** tests/Feature/SetupGuideTest.php */
import { expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { extensions } from '@/server/support/Extensions/Extensions';
import { UpgradeLink } from '@/server/support/Extensions/UpgradeLink';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

interface Step {
    key: string;
    done: boolean;
    href?: string;
}
interface Guide {
    percent: number;
    groups: { key: string; locked: string | null; steps: Step[] }[];
}

function guideUrl(workspace: Workspace, path = '/'): string {
    return workspace.url() + path;
}

function guideSteps(guide: Guide): Record<string, boolean> {
    return Object.fromEntries(guide.groups.flatMap((group) => group.steps.map((step) => [step.key, step.done])));
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

test('a new workspace gets the guide on every page, with the plan locked', async () => {
    const workspace = await WorkspaceFactory.new().create();
    extensions().setUpgradeLink(new UpgradeLink('Billing', 'workspace.settings.general'));

    (await actingAs(await ownerOf(workspace)).get(guideUrl(workspace, '/machines'))).assertInertia((page) =>
        page
            .where('setupGuide.percent', 0)
            .where('setupGuide.groups.3.key', 'plan')
            .where('setupGuide.groups.3.locked', 'Unlocks once a machine is connected')
            .where('setupGuide.groups.0.locked', null),
    );
});

test('steps tick off as the workspace fills in', async () => {
    const workspace = await WorkspaceFactory.new().create();
    extensions().setUpgradeLink(new UpgradeLink('Billing', 'workspace.settings.general'));
    await MachineFactory.new()
        .for(workspace)
        .create({
            services_count: 2,
            last_backup_at: null,
            inventory: { services: [{ name: 'nginx', details: { managed: 'true' } }, { name: 'redis', details: [] }] },
        });
    await workspace.members().attach(await UserFactory.new().create(), { role: 'admin' });

    const guide = (await actingAs(await ownerOf(workspace)).get(guideUrl(workspace))).inertiaProps('setupGuide') as Guide;

    expect(guideSteps(guide)).toMatchObject({
        machine: true,
        service: true,
        monitor: false,
        backups: false,
        members: true,
        security: false,
        plan: false,
    });
    expect(guide.percent).toBe(42);
    expect(guide.groups[3].locked).toBeNull();
});

test('hiding the guide puts it away for that person only', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const teammate = await UserFactory.new().create();
    await workspace.members().attach(teammate, { role: 'admin' });
    const owner = await ownerOf(workspace);

    await actingAs(owner).post(guideUrl(workspace, '/onboarding/dismiss'));

    (await actingAs(owner).get(guideUrl(workspace))).assertInertia((page) => page.where('setupGuide', null));
    (await actingAs(teammate).get(guideUrl(workspace))).assertInertia((page) => page.whereNot('setupGuide', null));
});

test('the sidebar keeps the guide while steps are left, even once it is hidden', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    await actingAs(owner).post(guideUrl(workspace, '/onboarding/dismiss'));

    (await actingAs(owner).get(guideUrl(workspace))).assertInertia((page) => page.where('setupGuide', null).where('setupStepsLeft', (left: number) => left > 0));
});

test('the sidebar drops the guide once every step is done', async () => {
    const owner = await UserFactory.new().withTwoFactor().create();
    const workspace = await WorkspaceFactory.new().for(owner, 'owner').create({ plan: Plan.Pro });
    await MachineFactory.new()
        .for(workspace)
        .create({ last_backup_at: now(), inventory: { services: [{ name: 'nginx', details: { managed: 'true' } }] } });
    await workspace.monitors().create({ name: 'Shop', type: 'http', url: 'https://example.com/', status: 'up', interval_seconds: 60, timeout_seconds: 10 });
    await workspace.members().attach(await UserFactory.new().create(), { role: 'admin' });

    (await actingAs(owner).get(guideUrl(workspace))).assertInertia((page) => page.where('setupGuide', null).where('setupStepsLeft', 0));
});

test('pages outside a workspace have no guide', async () => {
    (await actingAs(await UserFactory.new().create()).get('/settings/profile')).assertInertia((page) => page.where('setupGuide', null));
});

test('the setup guide page shows the same steps the sidebar counts', async () => {
    const workspace = await WorkspaceFactory.new().create();
    extensions().setUpgradeLink(new UpgradeLink('Billing', 'workspace.settings.general'));
    await MachineFactory.new().for(workspace).create({ last_backup_at: null });

    const response = (await actingAs(await ownerOf(workspace)).get(guideUrl(workspace, '/setup'))).assertOk();
    const props = response.inertiaProps() as { guide: Guide; setupGuide: Guide; hidden: boolean };

    expect(props.guide).toStrictEqual(props.setupGuide);
    expect(props.hidden).toBe(false);
    expect(props.guide.groups.map((group) => group.key)).toEqual(['connect', 'safe', 'team', 'plan']);
    expect(Object.values(guideSteps(props.guide)).filter((done) => !done)).toHaveLength(6);
});

test('the setup guide page keeps the steps after the guide is hidden', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    await actingAs(owner).post(guideUrl(workspace, '/onboarding/dismiss'));

    (await actingAs(owner).get(guideUrl(workspace, '/setup'))).assertInertia((page) =>
        page
            .component('workspace/SetupGuide')
            .where('setupGuide', null)
            .where('hidden', true)
            .where('guide.percent', 0)
            .where('guide.groups.0.steps.0.key', 'machine'),
    );
});

test('step links stay inside the workspace', async () => {
    const workspace = await WorkspaceFactory.new().create();

    const guide = (await actingAs(await ownerOf(workspace)).get(guideUrl(workspace, '/setup'))).inertiaProps('guide') as Guide;
    const hrefs = Object.fromEntries(guide.groups.flatMap((group) => group.steps.map((step) => [step.key, step.href])));

    expect(hrefs).toMatchObject({
        machine: workspace.url('machines'),
        service: workspace.url('services'),
        monitor: workspace.url('monitors'),
        backups: workspace.url('backups'),
        members: workspace.url('settings/members'),
        security: workspace.url('settings/security'),
    });
});

test('done steps say what got done', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await MachineFactory.new().for(workspace).count(2).create({ provider: 'Hetzner', last_backup_at: now().subHours(3) });
    await MachineFactory.new().for(workspace).create({ provider: 'Vultr', last_backup_at: null });
    for (const name of ['Shop', 'API']) {
        await workspace.monitors().create({ name, type: 'http', url: 'https://example.com/', status: 'up', interval_seconds: 60, timeout_seconds: 10 });
    }
    await workspace.members().attach(await UserFactory.new().create({ name: 'Maya Patel' }), { role: 'admin' });

    (await actingAs(await ownerOf(workspace)).get(guideUrl(workspace, '/setup'))).assertInertia((page) =>
        page
            .where('results.machine.summary', '3 machines connected')
            .where('results.machine.logos', [
                { name: 'Hetzner', icon: null },
                { name: 'Vultr', icon: null },
            ])
            .where('results.monitor.summary', '2 monitors, checked every minute')
            .where('results.backups.summary', 'Last backup 3 hours ago')
            .where('results.members.summary', '2 members')
            .has('results.members.people', 2)
            .where('results.security.summary', null)
            .where('discordUrl', config('serveros.brand.discord_url')),
    );
});
