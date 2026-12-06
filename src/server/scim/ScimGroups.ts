/**
 * App\Scim\ScimGroups (app/Scim/ScimGroups.php): creating, replacing, patching and deleting
 * provisioned groups, and keeping their members in step. A change to a group's name or
 * members recomputes the roles of the people it touches (ScimMembership.recompute).
 */
import { transaction } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import type { Workspace } from '@/server/models/Workspace';
import { ScimGroup } from './Models/ScimGroup';
import { ScimUser } from './Models/ScimUser';
import { ScimException } from './ScimException';
import { ScimFilter } from './ScimFilter';
import { ScimMembership } from './ScimMembership';
import { ScimPatch } from './ScimPatch';
import { isArray, isList, isScalar, listOf, mbCut, mbLength, phpString, type ScimObject } from './php';

async function groupWorkspace(group: ScimGroup): Promise<Workspace> {
    return (group.relationLoaded('workspace') ? group.getRelation('workspace') : await group.related('workspace')) as Workspace;
}

export const ScimGroups = {
    phpClass: 'App\\Scim\\ScimGroups',

    async create(workspace: Workspace, body: ScimObject): Promise<ScimGroup> {
        const name = displayName(body);
        if (await ScimGroup.forWorkspace(workspace).where('display_name_key', ScimGroup.key(name)).exists()) {
            throw ScimException.uniqueness(`A group called ${name} is already provisioned in ${workspace.name}.`);
        }
        const members = await memberIds(workspace, ScimFilter.get(body, 'members') ?? []);

        return transaction(async () => {
            const group = await ScimGroup.forWorkspace(workspace).create({
                display_name: name,
                external_id: externalId(body),
            });
            group.setRelation('workspace', workspace);
            await Activity.system(workspace, 'scim.group_create', name, null, members.length ? { members: members.length } : {});
            await sync(group, members, false);

            return group;
        });
    },

    async replace(group: ScimGroup, body: ScimObject): Promise<ScimGroup> {
        const members = ScimFilter.key(body, 'members') !== null ? await memberIds(await groupWorkspace(group), ScimFilter.get(body, 'members') ?? []) : null;

        return update(group, displayName(body), externalId(body), members);
    },

    async patch(group: ScimGroup, body: ScimObject): Promise<ScimGroup> {
        const current: ScimObject = { displayName: group.display_name };
        if (group.external_id !== null && group.external_id !== undefined) current.externalId = group.external_id;
        current.members = (await group.members().pluck<string>('uuid')).map((id) => ({ value: id }));

        const patched = ScimPatch.apply(current, body, ['displayName']);
        const members = ScimFilter.get(patched, 'members');

        return update(group, displayName(patched), externalId(patched), await memberIds(await groupWorkspace(group), isArray(members) ? members : []));
    },

    async delete(group: ScimGroup): Promise<void> {
        const workspace = await groupWorkspace(group);
        await transaction(async () => {
            const former = await group.members().get();
            await group.members().detach();
            await group.delete();
            await Activity.system(workspace, 'scim.group_delete', group.display_name, null, former.length ? { members: former.length } : {});
            await recompute(workspace, former);
        });
    },
};

async function update(group: ScimGroup, name: string, externalIdValue: string | null, members: number[] | null): Promise<ScimGroup> {
    const workspace = await groupWorkspace(group);
    if (
        ScimGroup.key(name) !== group.display_name_key &&
        (await ScimGroup.forWorkspace(workspace).where('display_name_key', ScimGroup.key(name)).whereKeyNot(group.id).exists())
    ) {
        throw ScimException.uniqueness(`Another group here is already called ${name}.`);
    }

    return transaction(async () => {
        const from = group.display_name;
        group.fill({ display_name: name, external_id: externalIdValue });
        const renamed = group.isDirty('display_name');
        await group.save();
        if (renamed) {
            await Activity.system(workspace, 'scim.group_rename', name, null, { from });
            await recompute(workspace, await group.members().get());
        }
        if (members !== null) await sync(group, members, true);

        return group;
    });
}

async function sync(group: ScimGroup, members: number[], record: boolean): Promise<void> {
    const workspace = await groupWorkspace(group);
    const current = (await group.members().pluck('scim_users.id')).map((id) => Number(id));
    const added = members.filter((id) => !current.includes(id));
    const removed = current.filter((id) => !members.includes(id));
    if (added.length === 0 && removed.length === 0) return;

    if (removed.length) await group.members().detach(removed);
    if (added.length) {
        const stamp = now();
        await group.members().attach(Object.fromEntries(added.map((id) => [id, { created_at: stamp }])));
    }
    await group.touch();

    if (record) {
        const names = async (ids: number[]): Promise<string[]> =>
            ids.length === 0 ? [] : (await ScimUser.query().whereKey(ids).orderBy('user_name').limit(5).pluck('user_name')).map(String);
        const meta: Record<string, unknown> = {};
        if (added.length) meta.added = added.length;
        if (removed.length) meta.removed = removed.length;
        const addedNames = await names(added);
        const removedNames = await names(removed);
        if (addedNames.length) meta.added_names = addedNames;
        if (removedNames.length) meta.removed_names = removedNames;
        await Activity.system(workspace, 'scim.group_members', group.display_name, null, meta);
    }

    await recompute(workspace, await ScimUser.query().whereKey([...added, ...removed]).get());
}

async function recompute(workspace: Workspace, users: ScimUser[]): Promise<void> {
    for (const scim of users) {
        scim.setRelation('workspace', workspace);
        await ScimMembership.recompute(scim);
    }
}

function displayName(body: ScimObject): string {
    const raw = ScimFilter.get(body, 'displayName');
    if (!isScalar(raw) || phpString(raw).trim() === '') throw ScimException.invalidValue('displayName is required.');
    const name = phpString(raw).trim();
    if (mbLength(name) > 255) throw ScimException.invalidValue('displayName is longer than 255 characters.');

    return name;
}

function externalId(body: ScimObject): string | null {
    const id = ScimFilter.get(body, 'externalId');

    return isScalar(id) && phpString(id).trim() !== '' ? mbCut(phpString(id).trim(), 255) : null;
}

async function memberIds(workspace: Workspace, members: unknown): Promise<number[]> {
    if (!isArray(members)) throw ScimException.invalidValue('members has to be a list.');
    const wanted: string[] = [];
    for (const member of isList(members) ? listOf(members) : [members]) {
        const value = isArray(member) ? ScimFilter.get(member, 'value') : member;
        if (typeof value !== 'string' || value.trim() === '') {
            throw ScimException.invalidValue('Each member needs a value: the id of a user provisioned here.');
        }
        const id = value.trim().toLowerCase();
        if (!wanted.includes(id)) wanted.push(id);
    }
    if (wanted.length === 0) return [];

    const valid = wanted.filter((id) => Str.isUuid(id));
    const found = valid.length === 0 ? {} : await ScimUser.forWorkspace(workspace).whereIn('uuid', valid).pluck<number>('id', 'uuid');
    const missing = wanted.filter((id) => !Object.prototype.hasOwnProperty.call(found, id));
    if (missing.length) throw ScimException.invalidValue('No user here has the id ' + missing[0] + '. Provision people before adding them to groups.');

    return Object.values(found).map((id) => Number(id));
}
