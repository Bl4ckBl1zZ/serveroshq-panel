/** tests/Feature/SavedViewsTest.php */
import { expect, test } from 'vitest';
import { db } from '@/server/db';
import { SavedView } from '@/server/models/SavedView';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Tags } from '@/server/support/Tags/Tags';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, pestTest } from '@tests/harness';

async function savedView(
    workspace: Workspace,
    user: User,
    name = 'Down on web-1',
    filters: Record<string, unknown> = { status: ['down'], machines: ['web-1'] },
    position = 1,
): Promise<SavedView> {
    return SavedView.query().create({
        workspace_id: workspace.id,
        user_id: user.id,
        page: 'projects',
        name,
        filters: { q: null, status: [], machines: [], sort: 'newest', env: null, ...filters },
        position,
    });
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const fresh = async (view: SavedView) => (await view.fresh())!;

test('machine views open with their saved filters and stay separate from projects, other users and workspaces', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const project = await savedView(workspace, owner);
    const other = await WorkspaceFactory.new().create({ owner_id: owner.id });
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    const team = String((await Tags.create(workspace, 'team:web')).id);
    const live = String((await Tags.create(workspace, 'live')).id);
    const filters = {
        q: 'web', env: 'production', provider: 'Hetzner', region: 'fsn1', tier: 'cx22',
        tags: [team, live].sort(), match: 'all', group: 'scope:team', sort: 'memory',
    };
    const response = await actingAs(owner).post(workspace.url('/saved-views'), {
        page: 'machines', name: 'Web', filters: { ...filters, tags: [live, team, live] },
    });
    const view = await SavedView.query().where('page', 'machines').sole();
    response.assertRedirect(workspace.url('/machines?view=' + view.id));
    expect(view.filters).toEqual(filters);
    expect(view.position).toBe(1);
    (await actingAs(owner).get(workspace.url('/machines?view=' + view.id))).assertInertia((page) =>
        page.component('workspace/Machines').where('activeView', view.id).has('savedViews', 1).where('savedViews.0.filters', filters),
    );
    (await actingAs(owner).get(workspace.url('/projects?view=' + view.id))).assertInertia((page) =>
        page.where('activeView', null).has('savedViews', 1).where('savedViews.0.id', project.id),
    );
    for (const [space, user] of [[workspace, viewer], [other, owner]] as const) {
        (await actingAs(user).get(space.url('/machines?view=' + view.id))).assertInertia((page) => page.where('activeView', null).has('savedViews', 0));
        (await actingAs(user).post(space.url('/saved-views/' + view.id + '/duplicate'))).assertNotFound();
        (await actingAs(user).delete(space.url('/saved-views/' + view.id))).assertNotFound();
    }
    (await actingAs(owner).patch(workspace.url('/saved-views/' + view.id), { filters: { sort: 'newest' } })).assertSessionHasErrors('filters.sort');
    expect((await fresh(view)).filters).toEqual(filters);
    (await actingAs(owner).delete(workspace.url('/saved-views/' + view.id))).assertRedirect();
    expect((await SavedView.query().sole()).id).toBe(project.id);
});

test('machine views accept large tag IDs and reject foreign or deleted tags on create and update', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const local = await Tags.create(workspace, 'web');
    const foreign = await Tags.create(await WorkspaceFactory.new().create(), 'web');
    const missing = await Tags.create(workspace, 'old');
    await missing.delete();
    await db().updateTable('tags').set({ id: 4821 }).where('id', '=', local.id).execute();
    const save = (tag: string) => actingAs(owner).post(workspace.url('/saved-views'), { page: 'machines', name: 'Web', filters: { tags: [tag] } });
    (await save('4821')).assertRedirect();
    const view = await SavedView.query().sole();
    for (const tag of [foreign, missing]) {
        (await save(String(tag.id))).assertSessionHasErrors('filters.tags.0');
        (await actingAs(owner).patch(workspace.url('/saved-views/' + view.id), { filters: { tags: [String(tag.id)] } })).assertSessionHasErrors('filters.tags.0');
    }
    expect((await SavedView.query().sole()).filters.tags).toEqual(['4821']);
});

test.each([
    [{ status: ['down'] }, 'filters'], [{ env: 'preview' }, 'filters.env'], [{ provider: ['Hetzner'] }, 'filters.provider'],
    [{ tags: ['web'] }, 'filters.tags.0'], [{ tags: ['01'] }, 'filters.tags.0'], [{ tags: ['9'.repeat(25)] }, 'filters.tags.0'],
    [{ match: 'either' }, 'filters.match'], [{ group: 'status' }, 'filters.group'], [{ sort: 'newest' }, 'filters.sort'],
] as const)('machine views reject invalid filters %j', async (filters, error) => {
    const workspace = await WorkspaceFactory.new().create();
    (await actingAs(await ownerOf(workspace)).post(workspace.url('/saved-views'), { page: 'machines', name: 'Invalid', filters })).assertSessionHasErrors(error);
    expect(await SavedView.query().count()).toBe(0);
});

test('anyone in the workspace can save a view of the projects list, and it opens', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    const response = await actingAs(viewer).post(workspace.url('/saved-views'), {
        page: 'projects',
        name: '  Down on web-1 ',
        filters: { q: ' shop ', status: ['down', 'pending', 'down'], machines: ['web-1'], sort: 'name', env: 'Staging', tags: ['team:web', 'team:web'], match: 'all' },
    });

    const view = await SavedView.query().sole();
    response.assertRedirect(workspace.url(`/projects?view=${view.id}`));
    expect(view.user_id).toBe(viewer.id);
    expect(view.workspace_id).toBe(workspace.id);
    expect(view.name).toBe('Down on web-1');
    expect(view.filters).toEqual({ q: 'shop', status: ['down', 'pending'], machines: ['web-1'], sort: 'name', env: 'Staging', tags: ['team:web'], match: 'all' });
});

test('a view saved with no filters keeps the defaults', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).post(workspace.url('/saved-views'), { page: 'projects', name: 'New view', filters: [] })).assertRedirect();

    expect((await SavedView.query().sole()).filters).toEqual({ q: null, status: [], machines: [], sort: 'newest', env: null, tags: [], match: 'any' });
});

test('the projects list shows only your own views, in order, and opens the one in the address', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const teammate = await UserFactory.new().create();
    await workspace.members().attach(teammate, { role: 'member' });
    const second = await savedView(workspace, owner, 'Second', undefined, 2);
    const first = await savedView(workspace, owner, 'First', undefined, 1);
    const theirs = await savedView(workspace, teammate, 'Theirs');
    const elsewhere = await WorkspaceFactory.new().create({ owner_id: workspace.owner_id });
    await savedView(elsewhere, owner, 'Other workspace');

    (await actingAs(owner).get(workspace.url(`/projects?view=${second.id}`))).assertInertia((page) =>
        page
            .component('workspace/Projects')
            .where('activeView', second.id)
            .has('savedViews', 2)
            .where('savedViews.0.id', first.id)
            .where('savedViews.0.name', 'First')
            .where('savedViews.1.id', second.id)
            .where('savedViews.1.filters', { q: null, status: ['down'], machines: ['web-1'], sort: 'newest', env: null, tags: [], match: 'any' }),
    );

    (await actingAs(owner).get(workspace.url(`/projects?view=${theirs.id}`))).assertInertia((page) => page.where('activeView', null).has('savedViews', 2));
    (await actingAs(owner).get(workspace.url('/projects?view=nope'))).assertInertia((page) => page.where('activeView', null));
    (await actingAs(teammate).get(workspace.url('/projects'))).assertInertia((page) => page.has('savedViews', 1).where('savedViews.0.name', 'Theirs'));
});

test('you can rename a view and update it with the current filters', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const view = await savedView(workspace, owner);

    (await actingAs(owner).patch(workspace.url(`/saved-views/${view.id}`), { name: 'Broken' })).assertRedirect();
    expect((await fresh(view)).name).toBe('Broken');
    expect((await fresh(view)).filters.status).toEqual(['down']);

    (await actingAs(owner).patch(workspace.url(`/saved-views/${view.id}`), { filters: { status: ['stopped'], sort: 'status' } })).assertRedirect();
    expect((await fresh(view)).name).toBe('Broken');
    expect((await fresh(view)).filters).toEqual({ q: null, status: ['stopped'], machines: [], sort: 'status', env: null, tags: [], match: 'any' });
});

test('duplicating a view puts the copy right after it and opens it', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const first = await savedView(workspace, owner, 'First', undefined, 1);
    const last = await savedView(workspace, owner, 'Last', { q: 'shop' }, 2);

    const response = await actingAs(owner).post(workspace.url(`/saved-views/${first.id}/duplicate`));

    const copy = (await SavedView.query().latest('id').first())!;
    response.assertRedirect(workspace.url(`/projects?view=${copy.id}`));
    expect(copy.name).toBe('First copy');
    expect(copy.filters).toEqual(first.filters);
    expect((await SavedView.query().orderBy('position').get()).map((v) => v.name)).toEqual(['First', 'First copy', 'Last']);
    expect((await fresh(last)).position).toBe(3);
});

test('you can delete a view', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const view = await savedView(workspace, owner);

    (await actingAs(owner).delete(workspace.url(`/saved-views/${view.id}`))).assertRedirect();

    expect(await SavedView.query().count()).toBe(0);
});

test('nobody else can change or delete your views, even the workspace owner', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });
    const view = await savedView(workspace, member);

    (await actingAs(owner).patch(workspace.url(`/saved-views/${view.id}`), { name: 'Mine now' })).assertNotFound();
    (await actingAs(owner).post(workspace.url(`/saved-views/${view.id}/duplicate`))).assertNotFound();
    (await actingAs(owner).delete(workspace.url(`/saved-views/${view.id}`))).assertNotFound();

    expect((await fresh(view)).name).toBe('Down on web-1');
    expect(await SavedView.query().count()).toBe(1);
});

test('a view can’t be reached through another workspace, or by people outside it', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const view = await savedView(workspace, owner);
    const other = await WorkspaceFactory.new().create({ owner_id: workspace.owner_id });
    const stranger = await UserFactory.new().create();

    (await actingAs(owner).patch(other.url(`/saved-views/${view.id}`), { name: 'Moved' })).assertNotFound();
    (await actingAs(owner).delete(other.url(`/saved-views/${view.id}`))).assertNotFound();
    (await actingAs(stranger).post(workspace.url('/saved-views'), { page: 'projects', name: 'Mine', filters: [] })).assertForbidden();
    (await actingAs(stranger).delete(workspace.url(`/saved-views/${view.id}`))).assertForbidden();

    expect((await fresh(view)).name).toBe('Down on web-1');
});

pestTest(
    'views only take the filters the page understands',
    {
        'unknown page': [{ page: 'billing' }, 'page'],
        'no name': [{ name: ' ' }, 'name'],
        'long name': [{ name: 'a'.repeat(61) }, 'name'],
        'unknown filter': [{ filters: { owner: 'sam' } }, 'filters'],
        'unknown status': [{ filters: { status: ['broken'] } }, 'filters.status.0'],
        'unknown sort': [{ filters: { sort: 'random' } }, 'filters.sort'],
        'status not a list': [{ filters: { status: 'down' } }, 'filters.status'],
        'machine not text': [{ filters: { machines: [['web-1']] } }, 'filters.machines.0'],
        'long search': [{ filters: { q: 'a'.repeat(201) } }, 'filters.q'],
        'no filters': [{ filters: null }, 'filters'],
    },
    async (payload: Record<string, unknown>, error: string) => {
        const workspace = await WorkspaceFactory.new().create();

        (
            await actingAs(await ownerOf(workspace)).post(workspace.url('/saved-views'), {
                page: 'projects',
                name: 'View',
                filters: { sort: 'newest' },
                ...payload,
            })
        ).assertSessionHasErrors(error);

        expect(await SavedView.query().count()).toBe(0);
    },
);

test('updating a view checks its filters too', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const view = await savedView(workspace, owner);

    (await actingAs(owner).patch(workspace.url(`/saved-views/${view.id}`), { filters: { sort: 'random' } })).assertSessionHasErrors('filters.sort');
    (await actingAs(owner).patch(workspace.url(`/saved-views/${view.id}`), { name: '' })).assertSessionHasErrors('name');

    expect((await fresh(view)).filters.sort).toBe('newest');
    expect((await fresh(view)).name).toBe('Down on web-1');
});

test('each person keeps a limited number of views per list', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    for (let i = 1; i <= SavedView.MAX_PER_PAGE; i++) {
        await savedView(workspace, owner, `View ${i}`, undefined, i);
    }

    (await actingAs(owner).post(workspace.url('/saved-views'), { page: 'projects', name: 'One more', filters: { sort: 'name' } })).assertSessionHasErrors('name');
    (await actingAs(owner).post(workspace.url(`/saved-views/${(await SavedView.query().first())!.id}/duplicate`))).assertSessionHasErrors('name');

    expect(await SavedView.query().count()).toBe(SavedView.MAX_PER_PAGE);
});

test('a workspace’s views go with it', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await savedView(workspace, await ownerOf(workspace));

    await workspace.delete();

    expect(await SavedView.query().count()).toBe(0);
});
