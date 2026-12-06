/**
 * App\Scim\ScimException (app/Scim/ScimException.php): a SCIM error with its status and
 * scimType, rendered as a SCIM error body wherever it is thrown (Scim.renderException).
 */
import type { JsonResponse } from '@/server/http/responses';
import { Scim } from './Scim';

export class ScimException extends Error {
    static phpClass = 'App\\Scim\\ScimException';

    constructor(
        readonly status: number,
        readonly detail: string,
        readonly scimType: string | null = null,
    ) {
        super(detail);
    }

    static invalidValue(detail: string): ScimException {
        return new ScimException(400, detail, 'invalidValue');
    }

    static invalidSyntax(detail: string): ScimException {
        return new ScimException(400, detail, 'invalidSyntax');
    }

    static invalidFilter(detail: string): ScimException {
        return new ScimException(400, detail, 'invalidFilter');
    }

    static invalidPath(detail: string): ScimException {
        return new ScimException(400, detail, 'invalidPath');
    }

    static noTarget(detail: string): ScimException {
        return new ScimException(400, detail, 'noTarget');
    }

    static uniqueness(detail: string): ScimException {
        return new ScimException(409, detail, 'uniqueness');
    }

    static notFound(detail: string): ScimException {
        return new ScimException(404, detail);
    }

    render(): JsonResponse {
        return Scim.error(this.status, this.detail, this.scimType);
    }
}
