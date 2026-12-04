/** tests/Feature/WelcomeTest.php */
import { expect, test } from 'vitest';
import { createWorkspace } from '@/server/actions/Workspaces/CreateWorkspace';
import { Plan } from '@/server/enums/Plan';
import { recommend } from '@/server/http/controllers/WorkspaceWelcomeController';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, pestTest } from '@tests/harness';

function welcomeUrl(workspace: Workspace, path = ''): string {
    return workspace.url() + '/' + path;
}

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

test('only a first workspace someone makes for themselves starts with the welcome flow', async () => {
    const user = await UserFactory.new().create();

    const first = await createWorkspace().create(user, null, 'First');
    const second = await createWorkspace().create((await user.fresh())!, null, 'Second');

    expect(first.onboarded_at).toBeNull();
    expect(second.onboarded_at).not.toBeNull();

    actingAs(await UserFactory.new().create({ is_admin: true }));
    const forThem = await createWorkspace().create(await UserFactory.new().create(), null, 'Theirs');
    expect(forThem.onboarded_at).not.toBeNull();
});

test('a new owner is sent to the welcome flow, but teammates and existing workspaces are not', async () => {
    const workspace = await WorkspaceFactory.new().welcoming().create();
    const teammate = await UserFactory.new().create();
    await workspace.members().attach(teammate.id, { role: 'admin' });

    (await actingAs(await ownerOf(workspace)).get(welcomeUrl(workspace))).assertRedirect(welcomeUrl(workspace, 'welcome'));
    (await actingAs(await ownerOf(workspace)).get(welcomeUrl(workspace, 'welcome'))).assertInertia((page) =>
        page.component('welcome/Welcome').where('recommended', 'pro').has('plans', 3),
    );

    (await actingAs(teammate).get(welcomeUrl(workspace))).assertInertia((page) => page.component('workspace/Home'));
    (await actingAs(teammate).get(welcomeUrl(workspace, 'welcome'))).assertRedirect(welcomeUrl(workspace).replace(/\/+$/, ''));

    const existing = await WorkspaceFactory.new().create();
    (await actingAs(await ownerOf(existing)).get(welcomeUrl(existing))).assertInertia((page) => page.component('workspace/Home'));
});

test('the answers are kept, and the plan recommended from them', async () => {
    const workspace = await WorkspaceFactory.new().welcoming().create();

    (await actingAs(await ownerOf(workspace)).post(welcomeUrl(workspace, 'welcome/about'), { segment: 'hosting', servers: '20+', team: true })).assertRedirect();

    expect((await workspace.fresh())!.welcome).toMatchObject({
        segment: 'hosting',
        servers: '20+',
        team: true,
        recommended: 'business',
    });

    (await actingAs(await ownerOf(workspace)).post(welcomeUrl(workspace, 'welcome/about'), { segment: 'pirate', servers: '1', team: false })).assertSessionHasErrors('segment');
});

test('the trial runs on the plan chosen in the welcome flow', async () => {
    const workspace = await WorkspaceFactory.new().welcoming().create();

    (await actingAs(await ownerOf(workspace)).post(welcomeUrl(workspace, 'welcome/plan'), { plan: 'business', interval: 'annual' })).assertRedirect();

    await workspace.refresh();
    expect(workspace.trial_plan).toBe(Plan.Business);
    expect(workspace.effectivePlan()).toBe(Plan.Business);
    expect(workspace.machineLimit()).toBe(25);
    expect((workspace.welcome as Record<string, unknown>).interval).toBe('annual');
    expect(((await Activity.query().where('action', 'workspace.trial_plan').sole()) as Activity).subject).toBe('Scale');

    await workspace.forceFill({ trial_ends_at: now().subDays(1) }).save();
    expect((await workspace.fresh())!.effectivePlan()).toBeNull();
});

test('finishing or skipping lands on the dashboard for good', async () => {
    const workspace = await WorkspaceFactory.new().welcoming().create();

    (await actingAs(await ownerOf(workspace)).post(welcomeUrl(workspace, 'welcome/finish'), { skipped_at: 'plan' })).assertRedirect(welcomeUrl(workspace).replace(/\/+$/, ''));

    expect((await workspace.fresh())!.onboarded_at).not.toBeNull();
    expect(((await workspace.fresh())!.welcome as Record<string, unknown>).skipped_at).toBe('plan');

    (await actingAs(await ownerOf(workspace)).get(welcomeUrl(workspace, 'welcome'))).assertRedirect(welcomeUrl(workspace).replace(/\/+$/, ''));
    (await actingAs(await ownerOf(workspace)).post(welcomeUrl(workspace, 'welcome/plan'), { plan: 'business', interval: 'monthly' })).assertForbidden();
});

pestTest(
    'the recommendation follows the servers and who will use it',
    {
        'no answers yet': [{}, Plan.Pro],
        'one server, alone': [{ segment: 'own', servers: '1', team: false }, Plan.Essential],
        'one server, a team': [{ segment: 'own', servers: '1', team: true }, Plan.Pro],
        'a handful': [{ segment: 'own', servers: '2-5', team: false }, Plan.Pro],
        'many servers': [{ segment: 'exploring', servers: '6-20', team: false }, Plan.Business],
        'an agency team': [{ segment: 'agency', servers: '2-5', team: true }, Plan.Business],
        'a hosting company on its own': [{ segment: 'hosting', servers: '2-5', team: false }, Plan.Pro],
    } as Record<string, [Record<string, unknown>, Plan]>,
    async (answers: Record<string, unknown>, plan: Plan) => {
        expect(recommend(answers)).toBe(plan);
    },
);
