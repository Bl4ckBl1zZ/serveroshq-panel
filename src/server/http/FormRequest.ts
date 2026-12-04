/**
 * Illuminate\Foundation\Http\FormRequest as a plain object: authorize, prepare,
 * rules, after hooks. `resolve(req)` runs them in Laravel's order
 * (prepareForValidation, authorize, validate) and returns the validated data.
 *
 *   // app/Http/Requests/UpdateWorkspaceRequest.php
 *   export const UpdateWorkspaceRequest = formRequest({
 *       authorize: (req) => Gate.forUser(req.user()).allows('manageSettings', req.routeParameter('workspace')),
 *       rules: () => ({ name: ['required', 'string', 'max:255'] }),
 *   });
 *   // in the controller: const data = await UpdateWorkspaceRequest.resolve(req);
 *
 * A false authorize() throws AuthorizationException ('This action is unauthorized.', 403);
 * failed rules throw ValidationException (422 JSON, or back with errors in the
 * bag `errorBag`, like $errorBag).
 */
import { Validator, type Attributes, type Messages, type Rules } from '@/server/laravel/validation/Validator';
import type { Request } from './Request';
import { AuthorizationException } from './responses';

type MaybePromise<T> = T | Promise<T>;

export interface FormRequestDefinition {
    /** prepareForValidation(): adjust input (req.merge(...)) before anything else. */
    prepare?(req: Request): MaybePromise<void>;
    /** authorize(): false -> 403. Omitted means allowed. */
    authorize?(req: Request): MaybePromise<boolean>;
    rules(req: Request): MaybePromise<Rules>;
    messages?(req: Request): Messages;
    attributes?(req: Request): Attributes;
    /** after(): callbacks that run after the rules, with the Validator. */
    after?(req: Request): ((validator: Validator) => unknown)[];
    /** $errorBag. */
    errorBag?: string;
    /** $stopOnFirstFailure. */
    stopOnFirstFailure?: boolean;
}

export interface FormRequest {
    definition: FormRequestDefinition;
    /** Run the request: prepare, authorize, validate. Resolves to validated(). */
    resolve(req: Request): Promise<Record<string, unknown>>;
}

export function formRequest(definition: FormRequestDefinition): FormRequest {
    return {
        definition,
        async resolve(req) {
            await definition.prepare?.(req);
            if (definition.authorize && !(await definition.authorize(req))) throw new AuthorizationException();
            const validator = Validator.make(req.all(), await definition.rules(req), definition.messages?.(req) ?? {}, definition.attributes?.(req) ?? {});
            if (definition.stopOnFirstFailure) validator.stopOnFirstFailure();
            const after = definition.after?.(req) ?? [];
            if (after.length) validator.after(after);
            return definition.errorBag ? validator.validateWithBag(definition.errorBag) : validator.validate();
        },
    };
}
