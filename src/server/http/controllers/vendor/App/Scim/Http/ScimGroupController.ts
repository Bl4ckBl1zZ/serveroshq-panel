/**
 * App\Scim\Http\ScimGroupController (app/Scim/Http/ScimGroupController.php): SCIM Groups.
 *
 *   index    GET    scim/v2/{tenant}/Groups
 *   search   POST   scim/v2/{tenant}/Groups/.search
 *   store    POST   scim/v2/{tenant}/Groups
 *   show     GET    scim/v2/{tenant}/Groups/{id}
 *   update   PUT    scim/v2/{tenant}/Groups/{id}
 *   patch    PATCH  scim/v2/{tenant}/Groups/{id}
 *   destroy  DELETE scim/v2/{tenant}/Groups/{id}
 */
import { Str } from '@/server/laravel/str';
import { noContent } from '@/server/http/responses';
import type { Request } from '@/server/http/Request';
import { scimBody, scimFilter, scimPage, scimResource, scimWorkspace, searchAsQuery } from '@/server/scim/Http/ScimRequest';
import { ScimGroup } from '@/server/scim/Models/ScimGroup';
import { Scim } from '@/server/scim/Scim';
import { ScimException } from '@/server/scim/ScimException';
import { ScimFilter } from '@/server/scim/ScimFilter';
import { ScimGroups } from '@/server/scim/ScimGroups';
import { ScimResources } from '@/server/scim/ScimResources';
import type { Handler } from '../../../../../types';

export const index: Handler = async (req) => {
    const workspace = scimWorkspace(req);
    const [start, count] = scimPage(req);
    const filter = scimFilter(req);
    const members = wantsMembers(req);
    const query = () => ScimGroup.forWorkspace(workspace).with('workspace').orderBy('id');

    if (filter === null) {
        const total = await query().count();
        const page = count === 0 ? [] : await query().skip(start - 1).take(count).get();
        const resources = [];
        for (const group of page) resources.push(ScimResources.select(await ScimResources.group(group, members), req));

        return Scim.json(ScimResources.list(resources, total, start));
    }

    let narrowed = query();
    const name = ScimFilter.equalityOn(filter, 'displayName');
    if (typeof name === 'string') narrowed = narrowed.where('display_name_key', ScimGroup.key(name));
    const externalId = ScimFilter.equalityOn(filter, 'externalId');
    if (typeof externalId === 'string') narrowed = narrowed.where('external_id', externalId);
    const id = ScimFilter.equalityOn(filter, 'id');
    if (typeof id === 'string') narrowed = narrowed.where('uuid', Str.isUuid(id) ? id.toLowerCase() : '');

    const matching = [];
    for (const group of await narrowed.get()) {
        const resource = await ScimResources.group(group);
        if (ScimFilter.matches(filter, resource)) matching.push(resource);
    }
    const resources = matching.slice(start - 1, start - 1 + count).map((resource) => {
        if (!members) delete resource.members;

        return ScimResources.select(resource, req);
    });

    return Scim.json(ScimResources.list(resources, matching.length, start));
};

export const search: Handler = (req, params) => {
    searchAsQuery(req);

    return index(req, params);
};

export const store: Handler = async (req) => {
    const group = await ScimGroups.create(scimWorkspace(req), scimBody(req));

    return scimResource(await ScimResources.group(await group.refresh()), 201);
};

export const show: Handler = async (req, params) =>
    scimResource(ScimResources.select(await ScimResources.group(await find(req, String(params.id)), wantsMembers(req)), req));

export const update: Handler = async (req, params) => {
    const group = await ScimGroups.replace(await find(req, String(params.id)), scimBody(req));

    return scimResource(await ScimResources.group(await group.refresh()));
};

export const patch: Handler = async (req, params) => {
    const group = await ScimGroups.patch(await find(req, String(params.id)), scimBody(req));

    return scimResource(ScimResources.select(await ScimResources.group(await group.refresh(), wantsMembers(req)), req));
};

export const destroy: Handler = async (req, params) => {
    await ScimGroups.delete(await find(req, String(params.id)));

    return noContent();
};

function wantsMembers(req: Request): boolean {
    const e = req.query.excludedAttributes;
    const a = req.query.attributes;
    const excluded = typeof e === 'string' ? e.split(',').map((name) => name.trim().toLowerCase()) : [];
    const only = typeof a === 'string' ? a.split(',').map((name) => name.trim().toLowerCase()) : [];

    return !excluded.includes('members') && (only.length === 0 || only.some((name) => name.startsWith('members')));
}

async function find(req: Request, id: string): Promise<ScimGroup> {
    const workspace = scimWorkspace(req);
    const group = Str.isUuid(id) ? await ScimGroup.forWorkspace(workspace).where('uuid', id.toLowerCase()).first() : null;
    if (group === null) throw ScimException.notFound(`No group here has the id ${id}.`);
    group.setRelation('workspace', workspace);

    return group;
}
