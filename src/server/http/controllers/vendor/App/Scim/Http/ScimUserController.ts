/**
 * App\Scim\Http\ScimUserController (app/Scim/Http/ScimUserController.php): SCIM Users.
 *
 *   index    GET    scim/v2/{tenant}/Users
 *   search   POST   scim/v2/{tenant}/Users/.search
 *   store    POST   scim/v2/{tenant}/Users
 *   show     GET    scim/v2/{tenant}/Users/{id}
 *   update   PUT    scim/v2/{tenant}/Users/{id}
 *   patch    PATCH  scim/v2/{tenant}/Users/{id}
 *   destroy  DELETE scim/v2/{tenant}/Users/{id}
 */
import { Str } from '@/server/laravel/str';
import { noContent } from '@/server/http/responses';
import type { Request } from '@/server/http/Request';
import { scimBody, scimFilter, scimPage, scimResource, scimWorkspace, searchAsQuery } from '@/server/scim/Http/ScimRequest';
import { ScimUser } from '@/server/scim/Models/ScimUser';
import { Scim } from '@/server/scim/Scim';
import { ScimException } from '@/server/scim/ScimException';
import { ScimFilter } from '@/server/scim/ScimFilter';
import { ScimResources } from '@/server/scim/ScimResources';
import { ScimUsers } from '@/server/scim/ScimUsers';
import type { Handler } from '../../../../../types';

export const index: Handler = async (req) => {
    const workspace = scimWorkspace(req);
    const [start, count] = scimPage(req);
    const filter = scimFilter(req);
    const query = () => ScimUser.forWorkspace(workspace).with('user', 'workspace').orderBy('id');

    if (filter === null) {
        const total = await query().count();
        const page = count === 0 ? [] : await query().skip(start - 1).take(count).get();
        const resources = [];
        for (const scim of page) resources.push(ScimResources.select(await ScimResources.user(scim), req));

        return Scim.json(ScimResources.list(resources, total, start));
    }

    let narrowed = query();
    const userName = ScimFilter.equalityOn(filter, 'userName');
    if (typeof userName === 'string') narrowed = narrowed.where('user_name_key', ScimUser.key(userName));
    const externalId = ScimFilter.equalityOn(filter, 'externalId');
    if (typeof externalId === 'string') narrowed = narrowed.where('external_id', externalId);
    const id = ScimFilter.equalityOn(filter, 'id');
    if (typeof id === 'string') narrowed = narrowed.where('uuid', Str.isUuid(id) ? id.toLowerCase() : '');

    const matching = [];
    for (const scim of await narrowed.get()) {
        const resource = await ScimResources.user(scim);
        if (ScimFilter.matches(filter, resource)) matching.push(resource);
    }
    const resources = matching.slice(start - 1, start - 1 + count).map((resource) => ScimResources.select(resource, req));

    return Scim.json(ScimResources.list(resources, matching.length, start));
};

export const search: Handler = (req, params) => {
    searchAsQuery(req);

    return index(req, params);
};

export const store: Handler = async (req) => {
    const scim = await ScimUsers.create(scimWorkspace(req), scimBody(req));

    return scimResource(await ScimResources.user(await scim.refresh()), 201);
};

export const show: Handler = async (req, params) => scimResource(ScimResources.select(await ScimResources.user(await find(req, String(params.id))), req));

export const update: Handler = async (req, params) => {
    const scim = await ScimUsers.replace(await find(req, String(params.id)), scimBody(req));

    return scimResource(await ScimResources.user(await scim.refresh()));
};

export const patch: Handler = async (req, params) => {
    const scim = await ScimUsers.patch(await find(req, String(params.id)), scimBody(req));

    return scimResource(ScimResources.select(await ScimResources.user(await scim.refresh()), req));
};

export const destroy: Handler = async (req, params) => {
    await ScimUsers.delete(await find(req, String(params.id)));

    return noContent();
};

async function find(req: Request, id: string): Promise<ScimUser> {
    const workspace = scimWorkspace(req);
    const scim = Str.isUuid(id) ? await ScimUser.forWorkspace(workspace).where('uuid', id.toLowerCase()).with('user').first() : null;
    if (scim === null) throw ScimException.notFound(`No user here has the id ${id}.`);
    scim.setRelation('workspace', workspace);

    return scim;
}
