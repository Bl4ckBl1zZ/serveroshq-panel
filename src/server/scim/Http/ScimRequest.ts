/**
 * The helpers upstream's ScimController base class (app/Scim/Http/ScimController.php) gives
 * the user and group controllers: the workspace and token the middleware found, the JSON
 * body, filters, paging and resource responses.
 */
import { abortUnless, type JsonResponse } from '@/server/http/responses';
import type { Request } from '@/server/http/Request';
import { Workspace } from '@/server/models/Workspace';
import { WorkspaceScimToken } from '../Models/WorkspaceScimToken';
import { Scim } from '../Scim';
import { ScimException } from '../ScimException';
import { ScimFilter, type ScimFilterNode } from '../ScimFilter';
import { isNumeric, isObject, isScalar, type ScimObject } from '../php';

export function scimWorkspace(req: Request): Workspace {
    const workspace = req.attributes.get('scim.workspace');
    abortUnless(workspace instanceof Workspace, 401);

    return workspace as Workspace;
}

export function scimToken(req: Request): WorkspaceScimToken {
    const token = req.attributes.get('scim.token');
    abortUnless(token instanceof WorkspaceScimToken, 401);

    return token as WorkspaceScimToken;
}

export function scimBody(req: Request): ScimObject {
    let data: unknown;
    try {
        data = JSON.parse(req.getContent());
    } catch {
        data = null;
    }
    // PHP's json_decode(..., true) turns {} and [] alike into an empty array, which is allowed.
    if (Array.isArray(data) && data.length === 0) return {};
    if (!isObject(data) || Array.isArray(data)) throw ScimException.invalidSyntax('The body has to be a JSON object.');

    return data;
}

/** A POST .search body becomes the query string, as if it had been a GET. */
export function searchAsQuery(req: Request): void {
    const body = scimBody(req);
    const list = (value: unknown): unknown => (Array.isArray(value) ? value.filter((v) => typeof v === 'string').join(',') : value);
    const query: Record<string, unknown> = {};
    const values: Record<string, unknown> = {
        filter: ScimFilter.get(body, 'filter'),
        startIndex: ScimFilter.get(body, 'startIndex'),
        count: ScimFilter.get(body, 'count'),
        attributes: list(ScimFilter.get(body, 'attributes')),
        excludedAttributes: list(ScimFilter.get(body, 'excludedAttributes')),
    };
    for (const [name, value] of Object.entries(values)) {
        if (isScalar(value)) query[name] = value;
    }
    req.query = query;
}

export function scimFilter(req: Request): ScimFilterNode | null {
    const filter = req.query.filter;

    return typeof filter === 'string' && filter.trim() !== '' ? ScimFilter.parse(filter) : null;
}

/** RFC 7644 §3.4.2.4: startIndex counts from 1. */
export function scimPage(req: Request): [start: number, count: number] {
    const s = req.query.startIndex;
    const c = req.query.count;
    const start = isNumeric(s) ? Math.max(1, Math.trunc(Number(s))) : 1;
    const count = isNumeric(c) ? Math.max(0, Math.min(Scim.MAX_RESULTS, Math.trunc(Number(c)))) : 100;

    return [start, count];
}

export function scimResource(resource: ScimObject, status = 200): JsonResponse {
    const meta = isObject(resource.meta) ? resource.meta : {};
    const headers: Record<string, string> = {};
    if (typeof meta.location === 'string') headers.Location = meta.location;
    if (typeof meta.version === 'string') headers.ETag = meta.version;

    return Scim.json(resource, status, headers);
}
