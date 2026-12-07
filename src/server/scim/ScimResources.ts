/**
 * App\Scim\ScimResources (app/Scim/ScimResources.php): turns ScimUser and ScimGroup rows into
 * SCIM resources and list responses, and applies `attributes` / `excludedAttributes`. What the
 * provider sent is kept as it sent it; ServerOS owns id, meta, schemas, groups, userName,
 * externalId and active (and never keeps a password).
 */
import crypto from 'node:crypto';
import type { Carbon } from '@/server/laravel/carbon';
import type { Request } from '@/server/http/Request';
import type { Workspace } from '@/server/models/Workspace';
import type { ScimGroup } from './Models/ScimGroup';
import type { ScimUser } from './Models/ScimUser';
import { Scim } from './Scim';
import { ScimFilter } from './ScimFilter';
import { ScimPath } from './ScimPath';
import { copy, isArray, isList, isObject, listOf, type ScimObject } from './php';

const SERVER_OWNED = ['id', 'meta', 'schemas', 'groups', 'userName', 'externalId', 'active', 'password'];

export const ScimResources = {
    phpClass: 'App\\Scim\\ScimResources',

    async user(scim: ScimUser): Promise<ScimObject> {
        const workspace = await scimWorkspace(scim);
        const stored: ScimObject = isObject(scim.resource) && !Array.isArray(scim.resource) ? copy(scim.resource as ScimObject) : {};
        for (const name of SERVER_OWNED) {
            const key = ScimFilter.key(stored, name);
            if (key !== null) delete stored[key];
        }

        const schemas = [Scim.USER];
        for (const [name, value] of Object.entries(stored)) {
            if (name.toLowerCase().startsWith('urn:') && isArray(value)) schemas.push(name);
        }

        const resource: ScimObject = { schemas, id: scim.uuid };
        if (scim.external_id !== null && scim.external_id !== undefined) resource.externalId = scim.external_id;
        resource.userName = scim.user_name;
        for (const [name, value] of Object.entries(stored)) {
            if (!(name in resource)) resource[name] = value;
        }
        resource.active = scim.active;
        const groups = await scim.groups().orderBy('display_name').get();
        resource.groups = groups.map((group) => ({
            value: group.uuid,
            display: group.display_name,
            $ref: Scim.baseUrl(workspace) + '/Groups/' + group.uuid,
            type: 'direct',
        }));
        resource.meta = meta(workspace, 'User', scim.uuid, scim.created_at, scim.updated_at);

        return resource;
    },

    async group(group: ScimGroup, members = true): Promise<ScimObject> {
        const workspace = await scimWorkspace(group);
        const resource: ScimObject = { schemas: [Scim.GROUP], id: group.uuid };
        if (group.external_id !== null && group.external_id !== undefined) resource.externalId = group.external_id;
        resource.displayName = group.display_name;
        if (members) {
            const rows = await group.members().orderBy('user_name').get();
            resource.members = rows.map((member) => ({
                value: member.uuid,
                display: member.user_name,
                $ref: Scim.baseUrl(workspace) + '/Users/' + member.uuid,
                type: 'User',
            }));
        }
        resource.meta = meta(workspace, 'Group', group.uuid, group.created_at, group.updated_at);

        return resource;
    },

    list(resources: ScimObject[], total: number, startIndex: number): ScimObject {
        return {
            schemas: [Scim.LIST],
            totalResults: total,
            itemsPerPage: resources.length,
            startIndex,
            Resources: [...resources],
        };
    },

    select(resource: ScimObject, req: Request): ScimObject {
        const only = paths(req.query.attributes);
        if (Object.keys(only).length > 0) {
            const out: ScimObject = {};
            for (const [key, value] of Object.entries(resource)) {
                const name = key.toLowerCase();
                if (name === 'id' || name === 'schemas') {
                    out[key] = value;
                } else if (Object.prototype.hasOwnProperty.call(only, name)) {
                    out[key] = only[name].length === 0 || !isArray(value) ? value : keep(value, only[name], true);
                }
            }

            return out;
        }

        const out = { ...resource };
        for (const [name, subs] of Object.entries(paths(req.query.excludedAttributes))) {
            const key = ScimFilter.key(out, name);
            if (key === null || name === 'id' || name === 'schemas') continue;
            if (subs.length === 0 || !isArray(out[key])) delete out[key];
            else out[key] = keep(out[key], subs, false);
        }

        return out;
    },
};

async function scimWorkspace(model: ScimUser | ScimGroup): Promise<Workspace> {
    return (model.relationLoaded('workspace') ? model.getRelation('workspace') : await model.related('workspace')) as Workspace;
}

function meta(workspace: Workspace, type: string, id: string, created: Carbon | null, updated: Carbon | null): Record<string, string | null> {
    const stamp = updated ?? created;

    return {
        resourceType: type,
        created: created?.toIso8601String() ?? null,
        lastModified: stamp?.toIso8601String() ?? null,
        location: Scim.baseUrl(workspace) + '/' + type + 's/' + id,
        version:
            'W/"' +
            crypto
                .createHash('sha1')
                .update(id + '|' + (stamp?.format('Y-m-d H:i:s.u') ?? ''))
                .digest('hex')
                .slice(0, 16) +
            '"',
    };
}

/** `attributes` or `excludedAttributes`, as lower-cased top-level names to the sub-attributes named under them ([] for all of it). */
function paths(list: unknown): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const part of (typeof list === 'string' ? list : '').split(',')) {
        const name = part.trim();
        if (name === '') continue;
        let top: string;
        let sub: string | null = null;
        if (name.toLowerCase().startsWith('urn:')) {
            const colon = name.lastIndexOf(':');
            const last = name.slice(colon + 1);
            const schema = name.slice(0, colon);
            if (['user', 'group'].includes(last.toLowerCase())) {
                top = name;
            } else if (ScimPath.isCore(schema)) {
                [top, sub] = splitOnce(last);
            } else {
                [top, sub] = [schema, last];
            }
        } else {
            [top, sub] = splitOnce(name);
        }
        top = top.toLowerCase();
        if (sub === null || (Object.prototype.hasOwnProperty.call(out, top) && out[top].length === 0)) {
            out[top] = [];
        } else {
            out[top] = [...(out[top] ?? []), sub.split('.')[0].toLowerCase()];
        }
    }

    return out;
}

function splitOnce(name: string): [string, string | null] {
    const dot = name.indexOf('.');

    return dot === -1 ? [name, null] : [name.slice(0, dot), name.slice(dot + 1)];
}

function keep(value: unknown, subs: string[], only: boolean): unknown {
    if (isList(value)) return listOf(value).map((item) => (isArray(item) ? keep(item, subs, only) : item));

    return Object.fromEntries(Object.entries(value as ScimObject).filter(([k]) => subs.includes(k.toLowerCase()) === only));
}
