/**
 * App\Scim\Http\ScimController (app/Scim/Http/ScimController.php): SCIM discovery for a
 * workspace. The helpers its subclasses use are in src/server/scim/Http/ScimRequest.ts.
 *
 *   serviceProviderConfig  GET scim/v2/{tenant}/ServiceProviderConfig
 *   resourceTypes          GET scim/v2/{tenant}/ResourceTypes
 *   resourceType           GET scim/v2/{tenant}/ResourceTypes/{id}
 *   schemas                GET scim/v2/{tenant}/Schemas
 *   schema                 GET scim/v2/{tenant}/Schemas/{id}
 */
import { scimWorkspace } from '@/server/scim/Http/ScimRequest';
import { Scim } from '@/server/scim/Scim';
import { ScimResources } from '@/server/scim/ScimResources';
import { ScimSchemas } from '@/server/scim/ScimSchemas';
import type { Handler } from '../../../../../types';

export const serviceProviderConfig: Handler = (req) => Scim.json(ScimSchemas.serviceProviderConfig(scimWorkspace(req)));

export const resourceTypes: Handler = (req) => {
    const types = ScimSchemas.resourceTypes(scimWorkspace(req));

    return Scim.json(ScimResources.list(types, types.length, 1));
};

export const resourceType: Handler = (req, params) => {
    const id = String(params.id);
    const type = ScimSchemas.resourceTypes(scimWorkspace(req)).find((t) => String(t.id).toLowerCase() === id.toLowerCase());

    return type === undefined ? Scim.error(404, `There's no resource type ${id}. There are User and Group.`) : Scim.json(type);
};

export const schemas: Handler = (req) => {
    const all = ScimSchemas.schemas(scimWorkspace(req));

    return Scim.json(ScimResources.list(all, all.length, 1));
};

export const schema: Handler = (req, params) => {
    const id = String(params.id);
    const found = ScimSchemas.schemas(scimWorkspace(req)).find((s) => String(s.id).toLowerCase() === id.toLowerCase());

    return found === undefined ? Scim.error(404, `There's no schema ${id}.`) : Scim.json(found);
};
