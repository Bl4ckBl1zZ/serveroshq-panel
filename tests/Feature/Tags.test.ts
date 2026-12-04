/** tests/Feature/TagsTest.php */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Kysely } from 'kysely';
import { expect, test } from 'vitest';
import { MoveMachines } from '@/server/actions/Machines/MoveMachines';
import { Auth } from '@/server/auth';
import { Artisan, artisan } from '@/server/console/kernel';
import { db } from '@/server/db';
import { hasColumn, hasTable } from '@/server/db/migrations/alter';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { ApplyMachinePolicy } from '@/server/jobs/ApplyMachinePolicy';
import { now } from '@/server/laravel/clock';
import { Scopes } from '@/server/mcp/Scopes';
import { Activity } from '@/server/models/Activity';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { Machine } from '@/server/models/Machine';
import type { MachinePolicy } from '@/server/models/MachinePolicy';
import { McpToken } from '@/server/models/McpToken';
import { Project } from '@/server/models/Project';
import { Tag } from '@/server/models/Tag';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { Queue } from '@/server/queue';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { Tags } from '@/server/support/Tags/Tags';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, postJson, withToken } from '@tests/harness';
import { daemonCsr } from '@tests/Support/Daemon';

function tagsUrl(workspace: Workspace, suffix = ''): string {
    return workspace.url() + '/tags' + suffix;
}

async function aTag(workspace: Workspace, name: string, color = 'gray'): Promise<Tag> {
    return (await Tag.query().forceCreate({ workspace_id: workspace.id, name, key: name.toLowerCase(), color })) as Tag;
}

async function aProject(workspace: Workspace, name: string): Promise<Project> {
    return (await Project.query().forceCreate({ workspace_id: workspace.id, name })) as Project;
}

async function tagNames(model: Machine | Project): Promise<string[]> {
    const fresh = (await model.fresh()) as Machine | Project;
    return ((await fresh.related<Tag[]>('tags')) ?? []).map((tag) => tag.name);
}

async function tagsViewer(workspace: Workspace): Promise<User> {
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    return viewer;
}

/** Machine ids an ApplyMachinePolicy job was pushed for, in order. */
function policyPushes(): number[] {
    return Queue.pushed(ApplyMachinePolicy).map((job) => (job as ApplyMachinePolicy).machineId);
}

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

async function sentences(entries: Activity[]): Promise<string[]> {
    const out: string[] = [];
    for (const entry of entries) out.push(await ActivityLine.sentence(entry));
    return out;
}

async function taggableCount(where: Record<string, unknown>): Promise<number> {
    let q = db().selectFrom('taggables').select('tag_id');
    for (const [column, value] of Object.entries(where)) q = q.where(column as never, '=', value as never);
    return (await q.execute()).length;
}

test('tags are created, renamed, recoloured and deleted from settings', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(tagsUrl(workspace), { name: '  team:web ', color: 'blue', description: 'The web team' })).assertSessionHasNoErrors();
    const tag = (await Tag.query().sole()) as Tag;
    expect(tag.name).toBe('team:web');
    expect(tag.key).toBe('team:web');
    expect(tag.color).toBe('blue');
    expect(tag.description).toBe('The web team');
    expect(tag.scope()).toBe('team');

    (await actingAs(owner).post(tagsUrl(workspace), { name: 'TEAM:WEB' })).assertSessionHasErrors('name');
    (await actingAs(owner).post(tagsUrl(workspace), { name: 'a,b' })).assertSessionHasErrors('name');
    (await actingAs(owner).post(tagsUrl(workspace), { name: 'x'.repeat(101) })).assertSessionHasErrors('name');
    (await actingAs(owner).post(tagsUrl(workspace), { name: 'Legacy' })).assertSessionHasNoErrors();
    const legacy = (await Tag.query().where('key', 'legacy').sole()) as Tag;
    expect(legacy.color).toBe(Tags.colorFor('Legacy'));

    (await actingAs(owner).patch(tagsUrl(workspace, '/' + tag.id), { name: 'Team:Frontend' })).assertSessionHasNoErrors();
    let fresh = (await tag.fresh()) as Tag;
    expect(fresh.name).toBe('Team:Frontend');
    expect(fresh.key).toBe('team:frontend');

    (await actingAs(owner).patch(tagsUrl(workspace, '/' + tag.id), { name: 'LEGACY' })).assertSessionHasErrors('name');
    expect(((await tag.fresh()) as Tag).name).toBe('Team:Frontend');

    (await actingAs(owner).patch(tagsUrl(workspace, '/' + tag.id), { name: 'team:frontend' })).assertSessionHasNoErrors();
    expect(((await tag.fresh()) as Tag).name).toBe('team:frontend');

    (await actingAs(owner).patch(tagsUrl(workspace, '/' + tag.id), { color: 'green' })).assertSessionHasNoErrors();
    (await actingAs(owner).patch(tagsUrl(workspace, '/' + tag.id), { color: 'neon' })).assertSessionHasErrors('color');
    fresh = (await tag.fresh()) as Tag;
    expect(fresh.color).toBe('green');

    (await actingAs(owner).delete(tagsUrl(workspace, '/' + legacy.id))).assertSessionHasNoErrors();
    expect(await Tag.query().pluck('name')).toEqual(['team:frontend']);

    expect(await sentences((await Activity.query().orderBy('id').get()) as Activity[])).toEqual([
        `${owner.name} created the tag team:web`,
        `${owner.name} created the tag Legacy`,
        `${owner.name} renamed a tag to Team:Frontend (was team:web)`,
        `${owner.name} renamed a tag to team:frontend (was Team:Frontend)`,
        `${owner.name} changed the tag team:frontend`,
        `${owner.name} deleted the tag Legacy`,
    ]);
});

test('viewers cannot change tags, and another workspace’s tags are not found', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const mine = await aTag(workspace, 'Mine');
    const machine = await MachineFactory.new().for(workspace).create();
    const other = await WorkspaceFactory.new().create();
    const theirs = await aTag(other, 'Theirs');
    const viewer = await tagsViewer(workspace);

    (await actingAs(viewer).get(workspace.url() + '/settings/tags')).assertOk().assertInertia((page) => page.where('canManage', false));
    (await actingAs(viewer).post(tagsUrl(workspace), { name: 'X' })).assertForbidden();
    (await actingAs(viewer).patch(tagsUrl(workspace, '/' + mine.id), { name: 'X' })).assertForbidden();
    (await actingAs(viewer).post(tagsUrl(workspace, '/' + mine.id + '/merge'), { into: mine.id })).assertForbidden();
    (await actingAs(viewer).delete(tagsUrl(workspace, '/' + mine.id))).assertForbidden();
    (await actingAs(viewer).post(tagsUrl(workspace, '/assign'), { type: 'machine', ids: [machine.id], add: ['X'] })).assertForbidden();

    const owner = await ownerOf(workspace);
    (await actingAs(owner).patch(tagsUrl(workspace, '/' + theirs.id), { name: 'Stolen' })).assertNotFound();
    (await actingAs(owner).post(tagsUrl(workspace, '/' + theirs.id + '/merge'), { into: mine.id })).assertNotFound();
    (await actingAs(owner).post(tagsUrl(workspace, '/' + mine.id + '/merge'), { into: theirs.id })).assertSessionHasErrors('into');
    (await actingAs(owner).delete(tagsUrl(workspace, '/' + theirs.id))).assertNotFound();
    expect(((await theirs.fresh()) as Tag).name).toBe('Theirs');
    expect(await Tag.query().count()).toBe(2);
    expect(await Activity.query().count()).toBe(0);
});

test('the tags settings page lists the workspace’s tags with how many machines and projects carry each', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const [a, b] = await MachineFactory.new().count(2).for(workspace).create();
    const shop = await aProject(workspace, 'Shop');
    const web = await aTag(workspace, 'team:web', 'blue');
    const idle = await aTag(workspace, 'Idle');
    await web.machines().attach([a.id, b.id]);
    await web.projects().attach(shop);
    await aTag(await WorkspaceFactory.new().create(), 'Elsewhere');

    (await actingAs(await ownerOf(workspace)).get(workspace.url() + '/settings/tags'))
        .assertOk()
        .assertInertia((page) =>
            page
                .component('workspace/settings/Tags')
                .where('canManage', true)
                .where('colors', [...Tags.COLORS])
                .where('tags', [
                    { id: idle.id, name: 'Idle', color: 'gray', description: null, scope: null, machines: 0, projects: 0 },
                    { id: web.id, name: 'team:web', color: 'blue', description: null, scope: 'team', machines: 2, projects: 1 },
                ]),
        );
});

test('machines and projects are tagged a few at a time or all at once', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const [a, b] = await MachineFactory.new().count(2).for(workspace).create();
    const shop = await aProject(workspace, 'Shop');
    const infra = await aTag(workspace, 'team:infra');
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'machine', ids: [a.id, b.id], add: [infra.id, 'EU'] })).assertSessionHasNoErrors();
    const eu = (await Tag.query().where('key', 'eu').sole()) as Tag;
    expect(await tagNames(a)).toEqual(['EU', 'team:infra']);
    expect(await tagNames(b)).toEqual(['EU', 'team:infra']);

    // A scoped tag takes the place of the one in its scope.
    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'machine', ids: [a.id], add: ['Team:Web'] })).assertSessionHasNoErrors();
    expect(await tagNames(a)).toEqual(['EU', 'Team:Web']);
    expect(await tagNames(b)).toEqual(['EU', 'team:infra']);

    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'machine', ids: [a.id, b.id], remove: ['eu'] })).assertSessionHasNoErrors();
    expect(await tagNames(a)).toEqual(['Team:Web']);
    expect(await tagNames(b)).toEqual(['team:infra']);

    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'machine', ids: [b.id], set: [eu.id, 'Critical'] })).assertSessionHasNoErrors();
    expect(await tagNames(b)).toEqual(['Critical', 'EU']);

    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'machine', ids: [b.id], set: [] })).assertSessionHasNoErrors();
    expect(await tagNames(b)).toEqual([]);

    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'project', ids: [shop.id], add: ['EU', 'team:infra'] })).assertSessionHasNoErrors();
    expect(await tagNames(shop)).toEqual(['EU', 'team:infra']);
    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'project', ids: [shop.id], add: ['team:web'], remove: [eu.id] })).assertSessionHasNoErrors();
    expect(await tagNames(shop)).toEqual(['Team:Web']);

    const assigned = (await Activity.query().where('action', 'tags.assign').orderBy('id').get()) as Activity[];
    expect(assigned).toHaveLength(7);
    expect(await ActivityLine.sentence(assigned[0])).toBe(`${owner.name} changed the tags of 2 machines`);
    expect(assigned[0].meta).toMatchObject({ type: 'machine', count: 2, added: 'team:infra, EU' });
    expect(await ActivityLine.sentence(assigned[6])).toBe(`${owner.name} changed the tags of 1 project`);

    // Nothing to change records nothing.
    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'project', ids: [shop.id], add: ['team:web'] })).assertSessionHasNoErrors();
    expect(await Activity.query().where('action', 'tags.assign').count()).toBe(7);
});

test('tagging refuses two tags of one scope, other workspaces’ machines and tags, and too many tags', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const theirMachine = await MachineFactory.new().create();
    const theirWorkspace = (await theirMachine.related<Workspace>('workspace'))!;
    const theirProject = await aProject(theirWorkspace, 'Theirs');
    const theirTag = await aTag(theirWorkspace, 'Theirs');
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'machine', ids: [machine.id], set: ['team:web', 'Team:Infra'] })).assertSessionHasErrors('set');
    (await actingAs(owner).postJson(tagsUrl(workspace, '/assign'), { type: 'machine', ids: [machine.id], add: ['team:web', 'team:infra'] }))
        .assertUnprocessable()
        .assertJsonValidationErrors('add');
    expect(await tagNames(machine)).toEqual([]);

    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'machine', ids: [machine.id, theirMachine.id], add: ['X'] })).assertNotFound();
    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'project', ids: [theirProject.id], add: ['X'] })).assertNotFound();
    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'machine', ids: [machine.id], add: [theirTag.id] })).assertSessionHasErrors('add');
    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'machine', ids: [machine.id], remove: ['Nope'] })).assertSessionHasErrors('remove');
    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'server', ids: [machine.id], add: ['X'] })).assertSessionHasErrors('type');

    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'machine', ids: [machine.id], add: Array.from({ length: 30 }, (_, i) => `t${i + 1}`) })).assertSessionHasNoErrors();
    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'machine', ids: [machine.id], add: ['one-more'] })).assertSessionHasErrors('tags');
    expect(await workspace.tags().where('key', 'one-more').exists(), 'a refused tag isn’t left behind').toBe(false);
    expect(await tagNames(machine)).toHaveLength(30);
    expect(await tagNames(theirMachine)).toHaveLength(0);
});

test('a refused tagging leaves no new tags behind', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'machine', ids: [machine.id], set: ['team:web', 'team:infra'] })).assertSessionHasErrors('set');
    (await actingAs(owner).postJson(workspace.url() + '/machines/connect', { tags: ['env:prod', 'env:staging'] })).assertUnprocessable().assertJsonValidationErrors('tags');

    expect(await Tag.query().count()).toBe(0);
    expect(await DaemonEnrolment.query().count()).toBe(0);
});

test('tagging a machine moves it to the policy with a rule for that tag, and the first policy in order wins', async () => {
    Queue.fake([ApplyMachinePolicy]);
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const [a, b] = await MachineFactory.new().count(2).for(workspace).create();
    const gpu = await aTag(workspace, 'gpu');
    const edge = await aTag(workspace, 'edge');
    const fallback = await MachinePolicies.defaultFor(workspace);
    const gpuPolicy = (await workspace.machinePolicies().create({ name: 'GPU', logs: false, position: 1, applies_to: [{ field: 'tag', value: String(gpu.id) }] })) as MachinePolicy;
    const edgePolicy = (await workspace.machinePolicies().create({ name: 'Edge', discovery: false, position: 2, applies_to: [{ field: 'tag', value: String(edge.id) }] })) as MachinePolicy;
    const owner = await ownerOf(workspace);
    const fresh = async (machine: Machine) => (await machine.fresh()) as Machine;

    expect((await MachinePolicies.resolve(a)).policy.id).toBe(fallback.id);

    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'machine', ids: [a.id], add: ['gpu'] })).assertSessionHasNoErrors();
    let resolved = await MachinePolicies.resolve(await fresh(a));
    expect(resolved.policy.id).toBe(gpuPolicy.id);
    expect(resolved.from).toBe('rule');
    expect((await MachinePolicies.resolve(await fresh(b))).from).toBe('default');
    expect(policyPushes()).toEqual([a.id]);

    // Already on GPU: a second matching tag doesn't change its policy, so nothing is sent.
    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'machine', ids: [a.id, b.id], add: ['edge'] })).assertSessionHasNoErrors();
    expect((await MachinePolicies.for(await fresh(a))).id).toBe(gpuPolicy.id);
    expect((await MachinePolicies.for(await fresh(b))).id).toBe(edgePolicy.id);
    expect(policyPushes()).toEqual([a.id, b.id]);

    (await actingAs(owner).post(workspace.url() + '/settings/machine-policies/order', { policies: [edgePolicy.id, gpuPolicy.id] })).assertSessionHasNoErrors();
    expect((await MachinePolicies.for(await fresh(a))).id).toBe(edgePolicy.id);
    expect(((await edgePolicy.fresh()) as MachinePolicy).position).toBeLessThan(((await gpuPolicy.fresh()) as MachinePolicy).position as number);
    expect(policyPushes()).toEqual([a.id, b.id, a.id]);
    expect(await ActivityLine.sentence((await Activity.query().where('action', 'machine_policy.reorder').sole()) as Activity)).toBe(`${owner.name} changed which machine policy comes first`);

    // The same order again changes nothing.
    (await actingAs(owner).post(workspace.url() + '/settings/machine-policies/order', { policies: [edgePolicy.id, gpuPolicy.id] })).assertSessionHasNoErrors();
    expect(await Activity.query().where('action', 'machine_policy.reorder').count()).toBe(1);

    // A machine's own pick still wins.
    await a.forceFill({ machine_policy_id: gpuPolicy.id }).save();
    resolved = await MachinePolicies.resolve(await fresh(a));
    expect(resolved.policy.id).toBe(gpuPolicy.id);
    expect(resolved.from).toBe('machine');

    (await actingAs(owner).post(tagsUrl(workspace, '/assign'), { type: 'machine', ids: [b.id], remove: [edge.id] })).assertSessionHasNoErrors();
    expect((await MachinePolicies.for(await fresh(b))).id).toBe(fallback.id);
    expect(policyPushes()).toEqual([a.id, b.id, a.id, b.id]);

    const other = (await (await WorkspaceFactory.new().create()).machinePolicies().create({ name: 'Theirs' })) as MachinePolicy;
    (await actingAs(owner).post(workspace.url() + '/settings/machine-policies/order', { policies: [other.id] })).assertSessionHasErrors('policies.0');
    (await actingAs(await tagsViewer(workspace)).post(workspace.url() + '/settings/machine-policies/order', { policies: [gpuPolicy.id] })).assertForbidden();
});

test('a policy rule can name its tag, and keeps it by id', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const gpu = await aTag(workspace, 'gpu');
    const fallback = await MachinePolicies.defaultFor(workspace);
    const url = workspace.url() + '/settings/machine-policies';
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(url, { name: 'GPU', ...fallback.settings(), applies_to: [{ field: 'tag', value: 'nope' }] })).assertSessionHasErrors('applies_to');
    (
        await actingAs(owner).post(url, {
            name: 'GPU',
            ...fallback.settings(),
            applies_to: [
                { field: 'tag', value: 'GPU' },
                { field: 'tag', value: String(gpu.id) },
            ],
        })
    ).assertSessionHasNoErrors();
    const policy = (await workspace.machinePolicies().where('name', 'GPU').sole()) as MachinePolicy;
    expect(policy.applies_to).toEqual([{ field: 'tag', value: String(gpu.id) }]);
    expect(policy.position).toBeGreaterThan(((await fallback.fresh()) as MachinePolicy).position as number);

    (await actingAs(owner).get(url)).assertInertia((page) => page.where('tags.0.name', 'gpu').where('policies.1.appliesTo', [{ field: 'tag', value: String(gpu.id) }]));

    const machine = await MachineFactory.new().for(workspace).create();
    await machine.tags().attach(gpu);
    (await actingAs(owner).get(workspace.url() + '/machines/' + machine.id + '/settings')).assertInertia((page) =>
        page.where('policy.from', 'rule').where('policy.rule', { field: 'tag', value: 'gpu' }),
    );
});

test('saving a machine’s tags on its settings page sends a changed policy once', async () => {
    Queue.fake([ApplyMachinePolicy]);
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    const gpu = await aTag(workspace, 'gpu');
    await workspace.machinePolicies().create({ name: 'GPU', applies_to: [{ field: 'tag', value: String(gpu.id) }] });

    (await actingAs(await ownerOf(workspace)).patch(workspace.url() + '/machines/' + machine.id, { name: 'web-1', environment: 'production', tags: ['gpu', 'team:web'] })).assertSessionHasNoErrors();

    expect(await tagNames(machine)).toEqual(['gpu', 'team:web']);
    expect(policyPushes()).toEqual([machine.id]);
});

test('merging a tag moves its machines, projects, policy rules, status pages and join commands to the other', async () => {
    Queue.fake([ApplyMachinePolicy]);
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const [a, b, c] = await MachineFactory.new().count(3).for(workspace).create();
    const shop = await aProject(workspace, 'Shop');
    const old = await aTag(workspace, 'frontend');
    const into = await aTag(workspace, 'web');
    const other = await aTag(workspace, 'db');
    await a.tags().attach(old);
    await b.tags().attach([old.id, into.id]);
    await c.tags().attach(into);
    await shop.tags().attach(old);
    const quiet = (await workspace.machinePolicies().create({
        name: 'Quiet',
        applies_to: [
            { field: 'tag', value: String(old.id) },
            { field: 'tag', value: String(into.id) },
        ],
    })) as MachinePolicy;
    const loud = (await workspace.machinePolicies().create({
        name: 'Loud',
        applies_to: [
            { field: 'tag', value: String(old.id) },
            { field: 'tier', value: 'big' },
        ],
    })) as MachinePolicy;
    const page = (await WorkspaceStatusPage.query().forceCreate({ workspace_id: workspace.id, slug: 'acme', title: 'Acme', machines: [], tags: [old.id, other.id] })) as WorkspaceStatusPage;
    const enrolment = (await DaemonEnrolment.query().create({ workspace_id: workspace.id, token_hash: 'b'.repeat(64), expires_at: now().addMinutes(5), metadata: { tags: [old.id] } })) as DaemonEnrolment;
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(tagsUrl(workspace, '/' + old.id + '/merge'), { into: into.id })).assertSessionHasNoErrors();

    expect(await Tag.query().find(old.id)).toBeNull();
    expect(await taggableCount({ tag_id: old.id })).toBe(0);
    expect(await tagNames(a)).toEqual(['web']);
    expect(await tagNames(b)).toEqual(['web']);
    expect(await tagNames(c)).toEqual(['web']);
    expect(await tagNames(shop)).toEqual(['web']);
    expect(((await quiet.fresh()) as MachinePolicy).applies_to).toEqual([{ field: 'tag', value: String(into.id) }]);
    expect(((await loud.fresh()) as MachinePolicy).applies_to).toEqual([
        { field: 'tag', value: String(into.id) },
        { field: 'tier', value: 'big' },
    ]);
    expect(((await page.fresh()) as WorkspaceStatusPage).tags).toEqual([into.id, other.id]);
    expect(((await enrolment.fresh()) as DaemonEnrolment).metadata).toEqual({ tags: [into.id] });
    expect(await ActivityLine.sentence((await Activity.query().where('action', 'tag.merge').sole()) as Activity)).toBe(`${owner.name} merged a tag into web (was frontend)`);
    // c was on Quiet through "web" all along; a and b stay on Quiet too.
    expect((await MachinePolicies.for((await c.fresh()) as Machine)).id).toBe(quiet.id);
    expect(policyPushes()).toEqual([]);

    (await actingAs(owner).post(tagsUrl(workspace, '/' + into.id + '/merge'), { into: into.id })).assertSessionHasErrors('into');
});

test('merging and renaming keep one tag per scope, and a merge sends the policy to machines that only had the target', async () => {
    Queue.fake([ApplyMachinePolicy]);
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const [a, b] = await MachineFactory.new().count(2).for(workspace).create();
    const old = await aTag(workspace, 'old');
    const infra = await aTag(workspace, 'team:infra');
    const web = await aTag(workspace, 'team:web');
    const plain = await aTag(workspace, 'plain');
    await a.tags().attach([old.id, web.id, plain.id]);
    await b.tags().attach(infra);
    const quiet = (await workspace.machinePolicies().create({ name: 'Quiet', applies_to: [{ field: 'tag', value: String(old.id) }] })) as MachinePolicy;
    const owner = await ownerOf(workspace);

    (await actingAs(owner).patch(tagsUrl(workspace, '/' + plain.id), { name: 'team:ops' })).assertSessionHasErrors('name');
    expect(((await plain.fresh()) as Tag).name).toBe('plain');

    (await actingAs(owner).post(tagsUrl(workspace, '/' + old.id + '/merge'), { into: infra.id })).assertSessionHasNoErrors();

    expect(await tagNames(a)).toEqual(['plain', 'team:infra']);
    expect((await MachinePolicies.for((await b.fresh()) as Machine)).id).toBe(quiet.id);
    expect(policyPushes()).toContain(b.id);
});

test('deleting a tag takes it off everything and out of policy rules and status pages', async () => {
    Queue.fake([ApplyMachinePolicy]);
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const machine = await MachineFactory.new().for(workspace).create();
    const shop = await aProject(workspace, 'Shop');
    const gone = await aTag(workspace, 'retired');
    const kept = await aTag(workspace, 'kept');
    await machine.tags().attach([gone.id, kept.id]);
    await shop.tags().attach(gone);
    const only = (await workspace.machinePolicies().create({ name: 'Only', logs: false, applies_to: [{ field: 'tag', value: String(gone.id) }] })) as MachinePolicy;
    const mixed = (await workspace.machinePolicies().create({
        name: 'Mixed',
        applies_to: [
            { field: 'tag', value: String(gone.id) },
            { field: 'region', value: 'lon1' },
        ],
    })) as MachinePolicy;
    const both = (await WorkspaceStatusPage.query().forceCreate({ workspace_id: workspace.id, slug: 'both', title: 'Both', machines: [], tags: [gone.id, kept.id] })) as WorkspaceStatusPage;
    expect((await MachinePolicies.for(machine)).id).toBe(only.id);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).delete(tagsUrl(workspace, '/' + gone.id))).assertSessionHasNoErrors();

    expect(await Tag.query().find(gone.id)).toBeNull();
    expect(await taggableCount({ tag_id: gone.id })).toBe(0);
    expect(await tagNames(machine)).toEqual(['kept']);
    expect(await tagNames(shop)).toEqual([]);
    expect(((await only.fresh()) as MachinePolicy).applies_to).toBeNull();
    expect(((await mixed.fresh()) as MachinePolicy).applies_to).toEqual([{ field: 'region', value: 'lon1' }]);
    expect(((await both.fresh()) as WorkspaceStatusPage).tags).toEqual([kept.id]);
    expect(Boolean((await MachinePolicies.for((await machine.fresh()) as Machine)).is_default)).toBe(true);
    expect(policyPushes()).toEqual([machine.id]);

    (await actingAs(owner).delete(tagsUrl(workspace, '/' + kept.id))).assertSessionHasNoErrors();
    expect(((await both.fresh()) as WorkspaceStatusPage).tags).toBeNull();
});

test('the fleet status page covers machines by their tags, including ones tagged later', fleetStatusPageCoversMachinesByTags);

async function fleetStatusPageCoversMachinesByTags(): Promise<void> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const online = async (name: string) => {
        const machine = await MachineFactory.new().for(workspace).create({ name });
        await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();
        return machine;
    };
    const lon = await online('lon-1');
    const nyc = await online('nyc-1');
    const picked = await online('picked');
    const london = await aTag(workspace, 'London');
    await lon.tags().attach(london);
    const page = (await WorkspaceStatusPage.query().forceCreate({ workspace_id: workspace.id, slug: 'acme', title: 'Acme', machines: [picked.id], tags: [london.id] })) as WorkspaceStatusPage;

    expect(await page.covers((await lon.fresh()) as Machine)).toBe(true);
    expect(await page.covers((await nyc.fresh()) as Machine)).toBe(false);
    expect(await page.covers((await picked.fresh()) as Machine)).toBe(true);
    expect((await page.coveredMachines()).map((m) => m.name)).toEqual(['lon-1', 'picked']);

    await nyc.tags().attach(london);
    expect(await page.covers((await nyc.fresh()) as Machine)).toBe(true);
    expect((await ((await page.fresh()) as WorkspaceStatusPage).coveredMachines()).map((m) => m.name)).toEqual(['lon-1', 'nyc-1', 'picked']);

    const elsewhere = await MachineFactory.new().create();
    expect(await page.covers(elsewhere)).toBe(false);

    (
        await actingAs(await ownerOf(workspace)).put(workspace.url() + '/settings/status-page', {
            enabled: true,
            public: true,
            slug: 'acme',
            title: 'Acme status',
            description: null,
            notice: null,
            notice_kind: null,
            show_uptime: true,
            machines: [],
            tags: [(await aTag(await WorkspaceFactory.new().create(), 'Theirs')).id],
        })
    ).assertSessionHasErrors('tags.0');
}

test('a join command with tags puts them on the machine as it enrols, following a merge in between, one per scope', async () => {
    config({ 'daemon.install_ready': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ ok: true }) });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const old = await aTag(workspace, 'old-name');
    const web = await aTag(workspace, 'web');
    const theirs = await aTag(await WorkspaceFactory.new().create(), 'theirs');
    const dir = path.join(os.tmpdir(), 'serveros-ca-test-' + randomBytes(5).toString('hex'));
    config({ 'daemon.ca_cert': dir + '/ca.crt', 'daemon.ca_key': dir + '/ca.key' });
    await Artisan.call('daemon:ca', { action: 'init' });
    const owner = await ownerOf(workspace);

    try {
        (await actingAs(owner).postJson(workspace.url() + '/machines/connect', { tags: [theirs.id] })).assertUnprocessable();

        (await actingAs(owner).getJson(workspace.url() + '/machines/connect/options')).assertOk().assertJsonPath('tags.0.name', 'old-name').assertJsonPath('tags.1.name', 'web');

        const command = String((await actingAs(owner).postJson(workspace.url() + '/machines/connect', { tags: [old.id, 'Region:LON'] })).assertOk().json('command'));
        const match = /--token='([a-f0-9]{64})'/.exec(command);
        const region = (await Tag.query().where('key', 'region:lon').sole()) as Tag;
        expect(((await DaemonEnrolment.query().sole()) as DaemonEnrolment).metadata).toEqual({ tags: [old.id, region.id] });

        (await actingAs(owner).post(tagsUrl(workspace, '/' + old.id + '/merge'), { into: web.id })).assertSessionHasNoErrors();
        expect(((await DaemonEnrolment.query().sole()) as DaemonEnrolment).metadata).toEqual({ tags: [web.id, region.id] });
        // Renamed into the scope of another tag the command carries: the machine still joins with one of them.
        (await actingAs(owner).patch(tagsUrl(workspace, '/' + web.id), { name: 'region:eu' })).assertSessionHasNoErrors();

        Auth.forgetTestUser();
        const enrol = (
            await postJson('/api/daemon/enrol', {
                token: match?.[1],
                csr: daemonCsr(),
                daemon_version: 'v0.1.1-pre.24',
                protocol_majors: [1],
                facts: { hostname: 'lon-1', os: 'ubuntu', interfaces: [] },
            })
        ).assertCreated();

        const machine = (await Machine.query().where('uid', enrol.json('machine_id')).sole()) as Machine;
        expect(((await machine.related<Tag[]>('tags')) ?? []).map((tag) => tag.name)).toEqual(['region:eu']);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('a deleted machine or project leaves no tag links, and a machine that moves workspace leaves its tags behind', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const [gone, mover, stays] = await MachineFactory.new().count(3).for(workspace).create();
    const shop = await aProject(workspace, 'Shop');
    const tag = await aTag(workspace, 'web');
    for (const machine of [gone, mover, stays]) {
        await machine.tags().attach(tag);
    }
    await shop.tags().attach(tag);

    await gone.delete();
    await shop.delete();
    expect(await taggableCount({ taggable_type: 'machine', taggable_id: gone.id })).toBe(0);
    expect(await taggableCount({ taggable_type: 'project', taggable_id: shop.id })).toBe(0);

    const to = await WorkspaceFactory.new().create({ owner_id: workspace.owner_id });
    await MoveMachines.make().move([(await mover.fresh()) as Machine], to, await ownerOf(workspace));
    expect(((await mover.fresh()) as Machine).workspace_id).toBe(to.id);
    expect(await tagNames(mover)).toEqual([]);
    expect(await tagNames(stays)).toEqual(['web']);
    expect(((await tag.fresh()) as Tag).workspace_id).toBe(workspace.id);
});

test('the projects list shows each project’s tags and the workspace’s', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const shop = await aProject(workspace, 'Shop');
    const tag = await aTag(workspace, 'team:web', 'blue');
    await shop.tags().attach(tag);

    (await actingAs((await workspace.related<User>('owner'))!).get(workspace.url() + '/projects'))
        .assertOk()
        .assertInertia((page) =>
            page
                .where('tags', [{ id: tag.id, name: 'team:web', color: 'blue', description: null, scope: 'team' }])
                .where('projects.0.id', shop.id)
                .where('projects.0.tags.0.name', 'team:web'),
        );
});

test('AI apps and the API list, create, change, merge and delete tags, and tag machines and projects', () => aiAppsAndTheApiManageTags());

export async function aiAppsAndTheApiManageTags(): Promise<void> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const key = await mcpKey(workspace);
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    const dbMachine = await MachineFactory.new().for(workspace).create({ name: 'db-1' });
    await MachineFactory.new().for(workspace).create({ name: 'spare' });
    const shop = await aProject(workspace, 'Shop');
    await aProject(workspace, 'Blog');
    type Row = Record<string, unknown>;
    const names = (rows: unknown) => (rows as Row[]).map((row) => row.name);

    const created = await mcpCall(workspace, key, 'create_tag', { name: 'team:infra', color: 'teal', description: 'Infra team' });
    expect(created.error).toBe(false);
    expect((created.data as Row).tag).toMatchObject({ name: 'team:infra', scope: 'team', color: 'teal', description: 'Infra team', machineCount: 0 });
    expect((await mcpCall(workspace, key, 'create_tag', { name: 'Team:Infra' })).error).toBe(true);

    const tagged = await mcpCall(workspace, key, 'tag_resources', { type: 'machine', resources: ['web-1', String(dbMachine.id)], tags: ['team:infra', 'EU'] });
    expect(tagged.error).toBe(false);
    expect((tagged.data as Row).changed).toBe(2);
    expect(await tagNames(web)).toEqual(['EU', 'team:infra']);
    expect(await tagNames(dbMachine)).toEqual(['EU', 'team:infra']);

    await mcpCall(workspace, key, 'tag_resources', { type: 'machine', resources: ['db-1'], tags: ['team:data'] });
    expect(await tagNames(dbMachine)).toEqual(['EU', 'team:data']);

    const replaced = await mcpCall(workspace, key, 'tag_resources', { type: 'machine', resources: ['db-1'], tags: ['critical'], replace: true });
    expect((replaced.data as Row).changed).toBe(1);
    expect(await tagNames(dbMachine)).toEqual(['critical']);
    expect((await mcpCall(workspace, key, 'tag_resources', { type: 'machine', resources: ['db-1'], tags: ['team:a', 'team:b'], replace: true })).error).toBe(true);

    await mcpCall(workspace, key, 'tag_resources', { type: 'project', resources: [shop.uid], tags: ['EU'] });
    expect(await tagNames(shop)).toEqual(['EU']);
    expect(names(((await mcpCall(workspace, key, 'list_projects', { tags: ['eu'] })).data as Row).projects)).toEqual(['Shop']);
    expect((((await mcpCall(workspace, key, 'list_projects')).data as Row).projects as Row[]).find((p) => p.name === 'Shop')?.tags).toEqual(['EU']);

    const listed = (await mcpCall(workspace, key, 'list_tags', { with_members: true })).data as Row;
    const listedTags = listed.tags as Row[];
    expect(names(listedTags)).toEqual(['critical', 'EU', 'team:data', 'team:infra']);
    const eu = listedTags.find((tag) => tag.name === 'EU')!;
    expect(eu).toMatchObject({ machineCount: 1, projectCount: 1 });
    expect(eu.machines).toEqual([{ id: web.id, name: 'web-1' }]);
    expect(eu.projects).toEqual([{ id: shop.uid, name: 'Shop' }]);

    const machinesFor = async (args: Row) => names(((await mcpCall(workspace, key, 'list_machines', args)).data as Row).machines);
    expect(await machinesFor({ tags: ['EU', 'team:infra'], match: 'all' })).toEqual(['web-1']);
    expect(await machinesFor({ tags: ['EU', 'critical'], match: 'all' })).toEqual([]);
    expect(await machinesFor({ tags: ['team:infra', 'critical'] })).toEqual(['db-1', 'web-1']);
    expect(await machinesFor({ tags: ['none'] })).toEqual(['spare']);

    const untagged = await mcpCall(workspace, key, 'untag_resources', { type: 'machine', resources: ['web-1', 'db-1'], tags: ['EU'] });
    expect((untagged.data as Row).changed).toBe(1);
    expect(await tagNames(web)).toEqual(['team:infra']);
    expect((await mcpCall(workspace, key, 'untag_resources', { type: 'machine', resources: ['web-1'], tags: ['Nope'] })).error).toBe(true);

    const color = Tags.COLORS.find((c) => c !== Tags.colorFor('critical'))!;
    const updated = await mcpCall(workspace, key, 'update_tag', { tag: 'critical', name: 'Critical', color });
    expect((updated.data as Row).tag).toMatchObject({ name: 'Critical', color });
    expect((updated.data as Row).changed).toEqual(['name', 'color']);
    expect((await mcpCall(workspace, key, 'update_tag', { tag: 'critical', name: 'eu' })).error).toBe(true);
    expect((await mcpCall(workspace, key, 'update_tag', { tag: 'critical' })).text).toContain('nothing to change');

    const merged = await mcpCall(workspace, key, 'merge_tags', { tag: 'team:data', into: 'team:infra' });
    expect(merged.error).toBe(false);
    expect((merged.data as Row).merged).toBe('team:data');
    expect(await Tag.query().where('key', 'team:data').exists()).toBe(false);

    expect((await mcpCall(workspace, key, 'delete_tag', { tag: 'Critical' })).text).toContain('confirm');
    expect((await mcpCall(workspace, key, 'delete_tag', { tag: 'Critical', confirm: 'critical' })).text).toContain('doesn’t match');
    expect(await Tag.query().where('key', 'critical').exists()).toBe(true);
    const deleted = await mcpCall(workspace, key, 'delete_tag', { tag: 'Critical', confirm: 'Critical' });
    expect((deleted.data as Row).deleted).toMatchObject({ name: 'Critical', machineCount: 1 });
    expect(await tagNames(dbMachine)).toEqual([]);

    expect(await Activity.query().whereIn('action', ['tag.create', 'tag.update', 'tag.merge', 'tag.delete']).orderBy('id').pluck('action')).toEqual([
        'tag.create',
        'tag.update',
        'tag.merge',
        'tag.delete',
    ]);
    expect(((await Activity.query().where('action', 'tags.assign').get()) as Activity[]).every((a) => (a.meta as Row | null)?.via === 'mcp')).toBe(true);

    const readOnly = await mcpKey(workspace, null, [Scopes.READ]);
    expect((await mcpCall(workspace, readOnly, 'list_tags')).error).toBe(false);
    expect((await mcpCall(workspace, readOnly, 'create_tag', { name: 'nope' })).error).toBe(true);

    const [, apiKey] = await McpToken.issueKey(workspace, await ownerOf(workspace), 'CI', [...Scopes.ALL], McpToken.API);
    (await withToken(apiKey).getJson('/api/v1/tags')).assertOk().assertJsonPath('data.tags.0.name', 'EU').assertJsonPath('data.tags.1.name', 'team:infra');
    (await withToken(apiKey).postJson('/api/v1/tags', { name: 'From API' })).assertSuccessful();
    expect(await Tag.query().where('key', 'from api').exists()).toBe(true);
}

/** Pest's toBe on arrays: the same keys and values, of the same types, in the same order. */
function sameArray(actual: unknown, expected: unknown): void {
    expect(actual).toStrictEqual(expected);
    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
}

test('the tags migration turns groups and labels into tags', async () => {
    // DB::table() on tables and columns the generated schema types don't have (they're rolled back).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const raw = () => db() as unknown as Kysely<any>;
    const insertGetId = async (table: string, values: Record<string, unknown>) => Number(((await raw().insertInto(table).values(values).returning('id').executeTakeFirstOrThrow()) as { id: unknown }).id);
    const value = async (table: string, id: number, column: string) => ((await raw().selectFrom(table).where('id', '=', id).select(column).executeTakeFirst()) as Record<string, unknown> | undefined)?.[column];

    const last = (await raw().selectFrom('migrations').select('migration').orderBy('batch', 'desc').orderBy('migration', 'desc').executeTakeFirst())?.migration;
    expect(last).toBe('2027_01_01_000000_create_tags');

    await artisan('migrate:rollback', { '--step': 1 }).assertSuccessful();
    expect(await hasTable(raw(), 'machine_groups')).toBe(true);
    expect(await hasTable(raw(), 'tags')).toBe(false);

    const workspace = await WorkspaceFactory.new().create();
    const other = await WorkspaceFactory.new().create();
    const at = now().toDateTimeString();
    const policy = (w: Workspace, name: string, rules: unknown[] | null = null, isDefault = false) =>
        insertGetId('machine_policies', { workspace_id: w.id, name, is_default: isDefault ? 1 : 0, applies_to: rules === null ? null : JSON.stringify(rules), created_at: at, updated_at: at });
    const defaultPolicy = await policy(workspace, 'Default', null, true);
    const byLabel = await policy(workspace, 'Acme', [
        { field: 'label:customer', value: ' acme ' },
        { field: 'tier', value: 'big' },
    ]);
    const grouped = await policy(workspace, 'Game');
    const mixed = await policy(workspace, 'Edge', [{ field: 'tier', value: 'edge' }]);
    const theirs = await policy(other, 'Theirs');

    const group = (w: Workspace, name: string, policyId: number | null = null) => insertGetId('machine_groups', { workspace_id: w.id, name, machine_policy_id: policyId, created_at: at, updated_at: at });
    const games = await group(workspace, 'Game nodes', grouped);
    const london = await group(workspace, 'London');
    const edgeNodes = await group(workspace, 'Edge nodes', mixed);
    const arena = await group(workspace, 'Arena', grouped);
    const theirGroup = await group(other, 'Game nodes');

    const machine = (w: Workspace, name: string, groupId: number | null, labels: Record<string, string> | null) =>
        insertGetId('machines', {
            workspace_id: w.id,
            name,
            ip_address: '203.0.113.10',
            provider: 'Other',
            environment: 'production',
            machine_group_id: groupId,
            labels: labels === null ? null : JSON.stringify(labels),
            created_at: at,
            updated_at: at,
        });
    const a = await machine(workspace, 'a', games, { customer: 'acme', rack: 'b2' });
    const b = await machine(workspace, 'b', london, { customer: 'zed', blank: '' });
    const c = await machine(workspace, 'c', null, null);
    const e = await machine(workspace, 'e', edgeNodes, null);
    const f = await machine(workspace, 'f', arena, null);
    const d = await machine(other, 'd', theirGroup, { customer: 'acme' });

    const page = await insertGetId('workspace_status_pages', {
        workspace_id: workspace.id,
        slug: 'acme',
        title: 'Acme',
        machines: JSON.stringify([c]),
        machine_groups: JSON.stringify([games, london]),
        created_at: at,
        updated_at: at,
    });
    const enrolment = await insertGetId('daemon_enrolments', {
        workspace_id: workspace.id,
        token_hash: 'c'.repeat(64),
        expires_at: now().addHour().toDateTimeString(),
        machine_group_id: london,
        metadata: JSON.stringify({ region: 'lon1', labels: { customer: 'new' } }),
        created_at: at,
        updated_at: at,
    });
    const used = await insertGetId('daemon_enrolments', {
        workspace_id: workspace.id,
        token_hash: 'd'.repeat(64),
        expires_at: at,
        used_at: at,
        machine_group_id: london,
        metadata: JSON.stringify({ labels: { customer: 'old' } }),
        created_at: at,
        updated_at: at,
    });

    await artisan('migrate').assertSuccessful();

    const tag = async (w: Workspace, key: string) =>
        Number((await raw().selectFrom('tags').where('workspace_id', '=', w.id).where('key', '=', key).select('id').executeTakeFirst())?.id ?? 0);
    const tagNamesOf = async (w: Workspace) => (await raw().selectFrom('tags').where('workspace_id', '=', w.id).orderBy('key').select('name').execute()).map((r) => r.name);
    sameArray(await tagNamesOf(workspace), ['Arena', 'customer:acme', 'customer:new', 'customer:zed', 'Edge nodes', 'Game nodes', 'London', 'rack:b2']);
    sameArray(await tagNamesOf(other), ['customer:acme', 'Game nodes']);
    expect((await raw().selectFrom('tags').select('color').execute()).every((r) => Tags.COLORS.includes(r.color))).toBe(true);

    const machineTags = async (id: number) => ((await (await Machine.query().find(id))!.related<Tag[]>('tags')) ?? []).map((t) => t.name);
    sameArray(await machineTags(a), ['customer:acme', 'Game nodes', 'rack:b2']);
    sameArray(await machineTags(b), ['customer:zed', 'London']);
    sameArray(await machineTags(c), []);
    sameArray(await (await Machine.query().find(d))!.tagIds(), [await tag(other, 'customer:acme'), await tag(other, 'game nodes')]);

    const rules = async (id: number) => JSON.parse(String(await value('machine_policies', id, 'applies_to'))) as unknown;
    const position = async (id: number) => Number(await value('machine_policies', id, 'position'));
    const policyFor = async (id: number) => (await MachinePolicies.for((await Machine.query().find(id))!)).id;
    sameArray(await rules(byLabel), [
        { field: 'tag', value: String(await tag(workspace, 'customer:acme')) },
        { field: 'tier', value: 'big' },
    ]);
    // Two groups on one policy without rules of its own both go on it.
    sameArray(await rules(grouped), [
        { field: 'tag', value: String(await tag(workspace, 'game nodes')) },
        { field: 'tag', value: String(await tag(workspace, 'arena')) },
    ]);
    expect(await raw().selectFrom('machine_policies').where('name', '=', 'Game (groups)').select('id').executeTakeFirst()).toBeUndefined();
    expect(await policyFor(f)).toBe(grouped);
    expect(await rules(defaultPolicy)).toBeNull();
    expect(await rules(theirs)).toBeNull();
    // A group's policy with rules of its own leaves those where they were and gets a copy for its group.
    sameArray(await rules(mixed), [{ field: 'tier', value: 'edge' }]);
    const copy = Number((await raw().selectFrom('machine_policies').where('name', '=', 'Edge (groups)').select('id').executeTakeFirst())?.id);
    sameArray(await rules(copy), [{ field: 'tag', value: String(await tag(workspace, 'edge nodes')) }]);
    // The groups' policies go first, then the rest by id.
    sameArray([await position(grouped), await position(copy), await position(defaultPolicy), await position(byLabel), await position(mixed)], [1, 2, 3, 4, 5]);
    expect(await policyFor(e)).toBe(copy);
    expect(await position(theirs)).toBe(1);

    sameArray(JSON.parse(String(await value('workspace_status_pages', page, 'tags'))), [await tag(workspace, 'game nodes'), await tag(workspace, 'london')]);
    sameArray(JSON.parse(String(await value('daemon_enrolments', enrolment, 'metadata'))), { region: 'lon1', tags: [await tag(workspace, 'london'), await tag(workspace, 'customer:new')] });
    sameArray(JSON.parse(String(await value('daemon_enrolments', used, 'metadata'))), { labels: { customer: 'old' } });

    // The old columns and table are gone, and policies resolve by the new rules.
    expect(await hasTable(raw(), 'machine_groups')).toBe(false);
    expect(await hasColumn(raw(), 'machines', 'labels')).toBe(false);
    expect(await hasColumn(raw(), 'machines', 'machine_group_id')).toBe(false);
    expect(await hasColumn(raw(), 'daemon_enrolments', 'machine_group_id')).toBe(false);
    expect(await hasColumn(raw(), 'workspace_status_pages', 'machine_groups')).toBe(false);
    expect(await policyFor(a)).toBe(grouped);
    expect(await policyFor(b)).toBe(defaultPolicy);

    // Rolled back, scoped tags go back to labels, in rules and join commands too;
    // groups aren't restored, so their rules go.
    await artisan('migrate:rollback', { '--step': 1 }).assertSuccessful();
    sameArray(JSON.parse(String(await value('machines', a, 'labels'))), { customer: 'acme', rack: 'b2' });
    sameArray(await rules(byLabel), [
        { field: 'label:customer', value: 'acme' },
        { field: 'tier', value: 'big' },
    ]);
    expect(await value('machine_policies', grouped, 'applies_to')).toBeNull();
    sameArray(JSON.parse(String(await value('daemon_enrolments', enrolment, 'metadata'))), { region: 'lon1', labels: { customer: 'new' } });

    // And migrated again, the rules point at the right tags.
    await artisan('migrate').assertSuccessful();
    sameArray(await rules(byLabel), [
        { field: 'tag', value: String(await tag(workspace, 'customer:acme')) },
        { field: 'tier', value: 'big' },
    ]);
    sameArray(JSON.parse(String(await value('daemon_enrolments', enrolment, 'metadata'))), { region: 'lon1', tags: [await tag(workspace, 'customer:new')] });
    expect(await policyFor(a)).toBe(byLabel);
});

