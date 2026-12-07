/**
 * App\Scim\Scim (app/Scim/Scim.php): SCIM 2.0 (RFC 7643, 7644) constants, the base URL an
 * identity provider is given, and the application/scim+json answers, errors included.
 *
 *   Scim.baseUrl(workspace)                      // https://serveros.example/scim/v2/12
 *   Scim.json(body, 201, { Location: url })
 *   Scim.error(409, 'Taken.', 'uniqueness')
 */
import { config } from '@/server/laravel/config';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import type { Request } from '@/server/http/Request';
import { AuthorizationException, HttpException, JsonResponse, TokenMismatchException } from '@/server/http/responses';
import { report } from '@/server/log';
import type { Workspace } from '@/server/models/Workspace';
import { ModelNotFoundException } from '@/server/orm/Builder';
import { ScimException } from './ScimException';

export const Scim = {
    phpClass: 'App\\Scim\\Scim',

    CONTENT_TYPE: 'application/scim+json',
    USER: 'urn:ietf:params:scim:schemas:core:2.0:User',
    GROUP: 'urn:ietf:params:scim:schemas:core:2.0:Group',
    ENTERPRISE_USER: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User',
    LIST: 'urn:ietf:params:scim:api:messages:2.0:ListResponse',
    PATCH: 'urn:ietf:params:scim:api:messages:2.0:PatchOp',
    ERROR: 'urn:ietf:params:scim:api:messages:2.0:Error',
    SERVICE_PROVIDER_CONFIG: 'urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig',
    RESOURCE_TYPE: 'urn:ietf:params:scim:schemas:core:2.0:ResourceType',
    SCHEMA: 'urn:ietf:params:scim:schemas:core:2.0:Schema',

    MAX_RESULTS: 200,
    RATE_LIMIT: 1200,

    // By id, not slug: the IdP keeps this URL and a slug can change.
    baseUrl(workspace: Workspace): string {
        return `${String(config('app.url') ?? '').replace(/\/+$/, '')}/scim/v2/${workspace.id}`;
    },

    json(body: Record<string, unknown>, status = 200, headers: Record<string, string> = {}): JsonResponse {
        const response = new JsonResponse(body, status, headers);
        response.headers.set('content-type', Scim.CONTENT_TYPE);
        return response;
    },

    error(status: number, detail: string, scimType: string | null = null, headers: Record<string, string> = {}): JsonResponse {
        const body: Record<string, unknown> = { schemas: [Scim.ERROR], status: String(status) };
        if (scimType !== null) body.scimType = scimType;
        body.detail = detail;
        return Scim.json(body, status, headers);
    },

    /**
     * Scim::renderException, asked before the panel's own rendering (the extensions seam). A
     * ScimException renders itself anywhere, as its render() does in Laravel; anything else
     * becomes a SCIM error only on scim/* requests.
     */
    renderException(e: unknown, req: Request): JsonResponse | null {
        if (e instanceof ScimException) return e.render();
        if (!req.is('scim/*')) return null;

        if (e instanceof ValidationException) return Scim.error(400, e.message, 'invalidValue');

        // Handler::prepareException: these are HTTP exceptions by the time the callbacks see them.
        let http: HttpException | null = null;
        if (e instanceof HttpException) http = e;
        else if (e instanceof ModelNotFoundException) http = new HttpException(404, e.message);
        else if (e instanceof AuthorizationException) http = new HttpException(e.status || 403, e.message);
        else if (e instanceof TokenMismatchException) http = new HttpException(419, e.message);
        if (http !== null) {
            const detail =
                http.status === 404
                    ? `There’s nothing at ${req.method} /${req.path()}.`
                    : http.status === 405
                      ? `${req.method} isn’t allowed on /${req.path()}.`
                      : http.message !== ''
                        ? http.message
                        : 'That didn’t work.';
            return Scim.error(http.status, detail, null, http.headers);
        }

        report(e);
        return Scim.error(
            500,
            config('app.debug') ? `${e instanceof Error ? e.constructor.name : typeof e}: ${e instanceof Error ? e.message : String(e)}` : 'Something went wrong on our side. Try again in a minute.',
        );
    },

    /** Scim::bool: booleans as providers send them ("False", "1", 0, true). */
    bool(value: unknown, fallback = true): boolean {
        if (typeof value === 'boolean') return value;
        if (typeof value === 'string' && ['true', '1'].includes(value.trim().toLowerCase())) return true;
        if (typeof value === 'string' && ['false', '0'].includes(value.trim().toLowerCase())) return false;
        if (typeof value === 'number' && Number.isInteger(value)) return value !== 0;
        return fallback;
    },
};
