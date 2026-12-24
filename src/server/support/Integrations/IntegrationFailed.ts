/**
 * App\Support\Integrations\IntegrationFailed (app/Support/Integrations/IntegrationFailed.php):
 * a provider call that didn't work, with a message a person can act on. The
 * message is shown as it is, so it never carries a secret. A form that just sent a
 * credential shows formMessage() instead.
 *
 *   throw new IntegrationFailed(__('Pick a region from the list.'), IntegrationFailed.INVALID, null, 'region');
 */
import { __ } from '@/server/laravel/translator';

export class IntegrationFailed extends Error {
    static readonly phpClass = 'App\\Support\\Integrations\\IntegrationFailed';

    static readonly CREDENTIALS = 'credentials';
    static readonly PERMISSION = 'permission';
    static readonly NOT_FOUND = 'not_found';
    static readonly RATE_LIMITED = 'rate_limited';
    static readonly UNAVAILABLE = 'unavailable';
    static readonly INVALID = 'invalid';
    static readonly INSECURE = 'insecure';
    static readonly CONFLICT = 'conflict';

    /** @param field the connect field it's about, when it's one the person can fix */
    constructor(
        message: string,
        readonly reason: string = IntegrationFailed.INVALID,
        readonly status: number | null = null,
        readonly field: string | null = null,
        readonly hint: string | null = null,
    ) {
        super(message);
        this.name = 'IntegrationFailed';
    }

    /**
     * `instanceof` that holds across copies of this module. A production build gives each route
     * bundle its own copy, while the providers that throw this live in the shared container: the
     * page's copy of CloudServers didn't recognise a provider's IntegrationFailed and never marked
     * the account failing. The real prototype chain decides first, then the PHP class.
     */
    static override [Symbol.hasInstance](value: unknown): boolean {
        if (Function.prototype[Symbol.hasInstance].call(this, value)) return true;
        if (typeof value !== 'object' || value === null) return false;
        for (let proto = Object.getPrototypeOf(value) as object | null; proto !== null; proto = Object.getPrototypeOf(proto) as object | null) {
            const ctor: unknown = (proto as { constructor?: unknown }).constructor;
            if (typeof ctor === 'function' && Object.prototype.hasOwnProperty.call(ctor, 'phpClass') && (ctor as { phpClass?: string }).phpClass === this.phpClass) return true;
        }
        return false;
    }

    /** A failure whose message is the panel's own fixed words, with nothing from the provider or the form in it. */
    static hint(message: string, reason: string = IntegrationFailed.INVALID, status: number | null = null, field: string | null = null): IntegrationFailed {
        return new IntegrationFailed(message, reason, status, field, message);
    }

    /**
     * What a form that just sent a credential shows: its hint, or one of a
     * few fixed messages in the panel's words, chosen by the kind of
     * failure, never the message itself. That can hold a provider's own
     * words or details, and a provider can repeat what it was sent.
     */
    formMessage(provider: string): string {
        if (this.hint !== null) return this.hint;
        if (this.reason === IntegrationFailed.CREDENTIALS) return __(':provider turned these details down. Check they’re copied in full and still valid.', { provider });
        if (this.reason === IntegrationFailed.PERMISSION) return __(':provider says these details aren’t allowed to do that. Check their permissions.', { provider });
        if (this.status === null) {
            return this.reason === IntegrationFailed.UNAVAILABLE
                ? __(':provider couldn’t be reached at that address. Check the address and try again.', { provider })
                : __(':provider couldn’t use these details. Check them and try again.', { provider });
        }
        if (this.status >= 500) return __(':provider isn’t answering properly right now. Try again in a few minutes.', { provider });

        return __(':provider turned the request down (HTTP :status).', { provider, status: this.status });
    }

    refusedCredentials(): boolean {
        return this.reason === IntegrationFailed.CREDENTIALS;
    }
}
