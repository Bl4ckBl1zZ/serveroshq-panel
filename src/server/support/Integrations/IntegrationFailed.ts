/**
 * App\Support\Integrations\IntegrationFailed (app/Support/Integrations/IntegrationFailed.php):
 * a provider call that didn't work, with a message a person can act on. The
 * message is shown as it is, so it never carries a secret.
 *
 *   throw new IntegrationFailed(__('Pick a region from the list.'), IntegrationFailed.INVALID, null, 'region');
 */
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

    refusedCredentials(): boolean {
        return this.reason === IntegrationFailed.CREDENTIALS;
    }
}
