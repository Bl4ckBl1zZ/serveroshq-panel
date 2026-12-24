/**
 * App\Http\Controllers\TagController (app/Http/Controllers/TagController.php): the
 * workspace's tags, and tagging machines and projects.
 *
 *   index    GET     {workspace}/settings/tags     workspace.settings.tags  (workspace/settings/Tags)
 *   store    POST    {workspace}/tags              workspace.tags.store
 *   assign   POST    {workspace}/tags/assign       workspace.tags.assign
 *   update   PATCH   {workspace}/tags/{tag}        workspace.tags.update
 *   destroy  DELETE  {workspace}/tags/{tag}        workspace.tags.destroy
 *   merge    POST    {workspace}/tags/{tag}/merge  workspace.tags.merge
 */
import { Gate } from '@/server/auth/gate';
import { transaction } from '@/server/db';
import { Rule } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { Tag } from '@/server/models/Tag';
import type { Workspace } from '@/server/models/Workspace';
import { Audited } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Tags, type TagType } from '@/server/support/Tags/Tags';
import { inertia } from '../inertia';
import { back } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit = { store: Audited, update: Audited, merge: Audited, destroy: Audited, assign: Audited };

export const index: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const usage = await Tags.usage(workspace);

    return inertia('workspace/settings/Tags', {
        workspace: await workspace.toPageProps(),
        canManage: await Gate.allows('manageMachines', workspace),
        colors: Tags.COLORS,
        tags: (await Tags.forPage(workspace)).map((tag) => ({
            ...tag,
            machines: usage[tag.id]?.machines ?? 0,
            projects: usage[tag.id]?.projects ?? 0,
        })),
    });
};

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({
        name: ['required', 'string', `max:${Tags.MAX_NAME}`],
        color: ['sometimes', 'nullable', Rule.in([...Tags.COLORS])],
        description: ['sometimes', 'nullable', 'string', `max:${Tags.MAX_DESCRIPTION}`],
    });

    const tag = await Tags.create(workspace, String(data.name), (data.color as string | null | undefined) ?? null, (data.description as string | null | undefined) ?? null);
    await Activity.record(workspace, 'tag.create', tag.name);

    return back();
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const tag = req.routeParameter<Tag>('tag');
    abortUnless(tag.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({
        name: [Rule.excludeIf(req.input('name') === tag.name), 'sometimes', 'required', 'string', `max:${Tags.MAX_NAME}`],
        color: ['sometimes', 'required', Rule.in([...Tags.COLORS])],
        description: ['sometimes', 'nullable', 'string', `max:${Tags.MAX_DESCRIPTION}`],
    });

    const before = tag.name;
    const fields = await Tags.update(tag, data);
    if (fields.length === 0) {
        AuditContext.nothingChanged();
    } else {
        await Activity.record(workspace, 'tag.update', tag.name, null, null, {
            ...(before !== tag.name ? { from: before } : {}),
            fields: fields.join(', '),
        });
    }

    return back();
};

export const merge: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const tag = req.routeParameter<Tag>('tag');
    abortUnless(tag.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({
        into: ['required', 'integer', Rule.exists('tags', 'id').where('workspace_id', workspace.id)],
    });

    const into = await workspace.tags().findOrFail(Math.trunc(Number(data.into)));
    await Tags.merge(tag, into);
    await Activity.record(workspace, 'tag.merge', into.name, null, null, { from: tag.name });

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const tag = req.routeParameter<Tag>('tag');
    abortUnless(tag.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    await Tags.delete(tag);
    await Activity.record(workspace, 'tag.delete', tag.name);

    return back();
};

/** Tags some machines or projects. Names that aren't tags yet are made. set replaces what each has; add and remove change it a few at a time. */
export const assign: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({
        type: ['required', Rule.in(Object.keys(Tags.TYPES))],
        ids: ['required', 'array', 'min:1', 'max:500'],
        'ids.*': ['integer'],
        set: ['sometimes', 'nullable', 'array', `max:${Tags.MAX_PER_RESOURCE}`],
        'set.*': ['required'],
        add: ['sometimes', 'array', `max:${Tags.MAX_PER_RESOURCE}`],
        'add.*': ['required'],
        remove: ['sometimes', 'array', 'max:100'],
        'remove.*': ['required'],
    });

    const type = data.type as TagType;
    const ids = (Object.values(data.ids as object) as unknown[]).map((id) => Math.trunc(Number(id)));
    const owned = await (type === 'machine' ? workspace.machines() : workspace.projects()).whereIn('id', ids).count();
    abortUnless(owned === new Set(ids).size, 404);

    const list = (value: unknown): unknown[] => (value === null || value === undefined ? [] : Object.values(value as object));

    // One transaction, so names made for a change that's then refused don't stay behind.
    const [set, add, remove, changed] = await transaction(async () => {
        const set = 'set' in data && data.set !== null ? await Tags.resolve(workspace, list(data.set), true, 'set') : null;
        const add = await Tags.resolve(workspace, list(data.add), true, 'add');
        const remove = await Tags.resolve(workspace, list(data.remove), false, 'remove');

        return [set, add, remove, await Tags.change(workspace, type, ids, set, add, remove)] as const;
    });
    if (changed === 0) {
        AuditContext.nothingChanged();
    } else {
        const added = [...(set ?? []).map((tag) => tag.name), ...add.map((tag) => tag.name)].join(', ');
        const removed = remove.map((tag) => tag.name).join(', ');
        await Activity.record(workspace, 'tags.assign', null, null, null, {
            type,
            count: changed,
            ...(added !== '' ? { added } : {}),
            ...(removed !== '' ? { removed } : {}),
        });
    }

    return back();
};
