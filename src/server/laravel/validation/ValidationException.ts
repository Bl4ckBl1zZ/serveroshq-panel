/**
 * Illuminate\Validation\ValidationException. The kernel renders it as a
 * redirect back with `errors` flashed (web) or a 422 `{message, errors}` (JSON).
 */
export type ErrorBag = Record<string, string[]>;

export class ValidationException extends Error {
    status = 422;
    errorBag = 'default';
    redirectTo: string | null = null;

    constructor(readonly errors: ErrorBag) {
        super(ValidationException.summarize(errors));
    }

    /** `ValidationException::withMessages([...])`. */
    static withMessages(messages: Record<string, string | string[]>): ValidationException {
        const errors: ErrorBag = {};
        for (const [k, v] of Object.entries(messages)) errors[k] = Array.isArray(v) ? v : [v];
        return new ValidationException(errors);
    }

    /** "The name field is required. (and 2 more errors)" */
    static summarize(errors: ErrorBag): string {
        const all = Object.values(errors).flat();
        if (all.length === 0) return 'The given data was invalid.';
        const extra = all.length - 1;
        return extra > 0 ? `${all[0]} (and ${extra} more ${extra === 1 ? 'error' : 'errors'})` : all[0];
    }

    setErrorBag(bag: string): this {
        this.errorBag = bag;
        return this;
    }

    redirectToUrl(url: string): this {
        this.redirectTo = url;
        return this;
    }
}
