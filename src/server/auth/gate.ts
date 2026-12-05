/**
 * Illuminate\Auth\Access\Gate and Response.
 *
 *   Gate.define('viewAdmin', (user) => user.is_admin && ...);
 *   Gate.policy('App\\Models\\Workspace', WorkspacePolicy);     // PHP class name or model class
 *   await Gate.allows('view', workspace);  await Gate.authorize('manageBilling', workspace);
 *   await Gate.forUser(user).allows('viewAdmin');
 *   await can(user, 'view', workspace);
 *   Gate.before((user, ability) => user.is_admin ? true : null);
 *
 * Callbacks and policy methods may be async and return a boolean, null (no
 * opinion) or a GateResponse. Like PHP, a guest is denied unless the ability or
 * policy method opts in (`{ allowGuests: true }` on define / `allowGuests` list on the policy),
 * standing in for PHP's nullable `?User $user` parameter.
 *
 * Policies are matched on the first argument: a model instance (its class or any
 * parent, or its `phpClass`) or a model class / PHP class name string.
 */
import { AuthorizationException } from '@/server/http/responses';
import { guard } from './index';
import type { Authenticatable } from './UserProvider';

/* eslint-disable @typescript-eslint/no-explicit-any */
type User = Authenticatable | any;
type Result = boolean | null | undefined | void | GateResponse;
export type AbilityCallback = (user: User, ...args: any[]) => Result | Promise<Result>;
export type BeforeCallback = (user: User, ability: string, args: unknown[]) => Result | Promise<Result>;
export type AfterCallback = (user: User, ability: string, result: boolean | null, args: unknown[]) => Result | Promise<Result>;

/** A policy: an object (or class with a no-arg constructor) of ability methods, plus optional `before`. */
export interface Policy {
    before?: (user: User, ability: string, ...args: any[]) => Result | Promise<Result>;
    /** Methods that run for guests too (PHP `?User $user`). */
    allowGuests?: readonly string[];
    [method: string]: any;
}
type PolicyLike = Policy | (new () => Policy);

/** Illuminate\Auth\Access\Response. */
export class GateResponse {
    constructor(
        readonly allowedFlag: boolean,
        readonly responseMessage: string | null = null,
        readonly responseCode: unknown = null,
        public responseStatus: number | null = null,
    ) {}

    static allow(message: string | null = null, code: unknown = null): GateResponse {
        return new GateResponse(true, message, code);
    }

    static deny(message: string | null = null, code: unknown = null): GateResponse {
        return new GateResponse(false, message, code);
    }

    static denyWithStatus(status: number, message: string | null = null, code: unknown = null): GateResponse {
        return new GateResponse(false, message, code, status);
    }

    static denyAsNotFound(message: string | null = null, code: unknown = null): GateResponse {
        return GateResponse.denyWithStatus(404, message, code);
    }

    allowed(): boolean {
        return this.allowedFlag;
    }

    denied(): boolean {
        return !this.allowedFlag;
    }

    message(): string | null {
        return this.responseMessage;
    }

    code(): unknown {
        return this.responseCode;
    }

    status(): number | null {
        return this.responseStatus;
    }

    /** Throw AuthorizationException when denied. */
    authorize(): this {
        if (this.denied()) {
            const e = new AuthorizationException(this.responseMessage || 'This action is unauthorized.');
            if (this.responseStatus) e.status = this.responseStatus;
            (e as AuthorizationException & { code?: unknown }).code = this.responseCode;
            throw e;
        }
        return this;
    }
}

export { GateResponse as Response };

interface Ability {
    callback: AbilityCallback;
    allowGuests: boolean;
}

interface GateState {
    abilities: Map<string, Ability>;
    policies: Map<unknown, PolicyLike>;
    before: { cb: BeforeCallback; allowGuests: boolean }[];
    after: { cb: AfterCallback; allowGuests: boolean }[];
}

const globalKey = Symbol.for('serveros.gate');
const g = globalThis as unknown as Record<symbol, GateState>;
const state: GateState = (g[globalKey] ??= { abilities: new Map(), policies: new Map(), before: [], after: [] });

function camel(s: string): string {
    return s.replace(/[-_\s]+(.)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : ''));
}

function policyInstance(p: PolicyLike): Policy {
    return typeof p === 'function' ? new (p as new () => Policy)() : p;
}

/** Find the policy for a model instance, model class or PHP class name. */
export function getPolicyFor(target: unknown): Policy | null {
    if (target === null || target === undefined) return null;
    if (typeof target === 'string') {
        const p = state.policies.get(target);
        return p ? policyInstance(p) : null;
    }
    let cls: unknown = typeof target === 'function' ? target : typeof target === 'object' ? (target as object).constructor : null;
    while (cls && cls !== Object && cls !== Function.prototype) {
        const p = state.policies.get(cls) ?? state.policies.get((cls as { phpClass?: string }).phpClass);
        if (p) return policyInstance(p);
        cls = Object.getPrototypeOf(cls);
    }
    return null;
}

function toResponse(result: Result): GateResponse | null {
    if (result instanceof GateResponse) return result;
    if (result === null || result === undefined) return null;
    return result ? GateResponse.allow() : GateResponse.deny();
}

export class UserGate {
    constructor(protected readonly resolveUser: () => User | null) {}

    /** The raw result: GateResponse, or null when nobody had an opinion (= denied). */
    async raw(ability: string, args: unknown[] = []): Promise<GateResponse | null> {
        const user = this.resolveUser() ?? null;
        let result: GateResponse | null = null;
        for (const { cb, allowGuests } of state.before) {
            if (user === null && !allowGuests) continue;
            result = toResponse(await cb(user, ability, args));
            if (result) break;
        }
        if (!result) result = await this.callAuthCallback(user, ability, args);
        for (const { cb, allowGuests } of state.after) {
            if (user === null && !allowGuests) continue;
            const after = toResponse(await cb(user, ability, result ? result.allowed() : null, args));
            if (result === null && after) result = after;
        }
        return result;
    }

    protected async callAuthCallback(user: User | null, ability: string, args: unknown[]): Promise<GateResponse | null> {
        const policy = args.length ? getPolicyFor(args[0]) : null;
        if (policy) {
            const method = typeof policy[ability] === 'function' ? ability : camel(ability);
            const guests = (policy.allowGuests ?? []).includes(method);
            // Like Laravel's resolvePolicyCallback: the policy (and its `before`) only answers
            // abilities it has a method for; others fall through to Gate.define.
            if (typeof policy[method] === 'function') {
                if (typeof policy.before === 'function' && (user !== null || (policy.allowGuests ?? []).includes('before'))) {
                    const before = toResponse(await policy.before(user, ability, ...args));
                    if (before) return before;
                }
                if (user === null && !guests) return null;
                // A class (not instance) as the first argument only selects the policy.
                const rest = typeof args[0] === 'function' || typeof args[0] === 'string' ? args.slice(1) : args;
                return toResponse(await policy[method](user, ...rest));
            }
        }
        const defined = state.abilities.get(ability);
        if (defined) {
            if (user === null && !defined.allowGuests) return null;
            return toResponse(await defined.callback(user, ...args));
        }
        return null;
    }

    async inspect(ability: string, ...args: unknown[]): Promise<GateResponse> {
        const r = await this.raw(ability, args);
        return r ?? GateResponse.deny();
    }

    async allows(ability: string | string[], ...args: unknown[]): Promise<boolean> {
        return this.check(ability, ...args);
    }

    async denies(ability: string | string[], ...args: unknown[]): Promise<boolean> {
        return !(await this.check(ability, ...args));
    }

    /** Every ability allowed. */
    async check(abilities: string | string[], ...args: unknown[]): Promise<boolean> {
        for (const a of Array.isArray(abilities) ? abilities : [abilities]) {
            if (!(await this.inspect(a, ...args)).allowed()) return false;
        }
        return true;
    }

    /** At least one ability allowed. */
    async any(abilities: string[], ...args: unknown[]): Promise<boolean> {
        for (const a of abilities) if ((await this.inspect(a, ...args)).allowed()) return true;
        return false;
    }

    async none(abilities: string[], ...args: unknown[]): Promise<boolean> {
        return !(await this.any(abilities, ...args));
    }

    /** Throws AuthorizationException (403, or the response's status) when denied. */
    async authorize(ability: string, ...args: unknown[]): Promise<GateResponse> {
        return (await this.inspect(ability, ...args)).authorize();
    }
}

/** Inside a request: the guard's user. Outside: the acting-as user, if any. */
function currentUser(): User | null {
    return guard().user();
}

const defaultGate = new UserGate(currentUser);

export const Gate = {
    define(ability: string, callback: AbilityCallback, options: { allowGuests?: boolean } = {}): void {
        state.abilities.set(ability, { callback, allowGuests: options.allowGuests ?? false });
    },
    /** Gate::policy(Model::class, Policy::class): key is the model class or its PHP class name. */
    policy(model: unknown, policy: PolicyLike): void {
        state.policies.set(model, policy);
    },
    getPolicyFor,
    has(ability: string): boolean {
        return state.abilities.has(ability);
    },
    abilities(): string[] {
        return [...state.abilities.keys()];
    },
    before(cb: BeforeCallback, options: { allowGuests?: boolean } = {}): void {
        state.before.push({ cb, allowGuests: options.allowGuests ?? false });
    },
    after(cb: AfterCallback, options: { allowGuests?: boolean } = {}): void {
        state.after.push({ cb, allowGuests: options.allowGuests ?? false });
    },
    forUser(user: User | null): UserGate {
        return new UserGate(() => user);
    },
    raw: (ability: string, args: unknown[] = []) => defaultGate.raw(ability, args),
    inspect: (ability: string, ...args: unknown[]) => defaultGate.inspect(ability, ...args),
    allows: (ability: string | string[], ...args: unknown[]) => defaultGate.allows(ability, ...args),
    denies: (ability: string | string[], ...args: unknown[]) => defaultGate.denies(ability, ...args),
    check: (ability: string | string[], ...args: unknown[]) => defaultGate.check(ability, ...args),
    any: (abilities: string[], ...args: unknown[]) => defaultGate.any(abilities, ...args),
    none: (abilities: string[], ...args: unknown[]) => defaultGate.none(abilities, ...args),
    authorize: (ability: string, ...args: unknown[]) => defaultGate.authorize(ability, ...args),
    /** Remove every definition (tests). Policies are re-registered by `registerPolicies()`. */
    flush(): void {
        state.abilities.clear();
        state.policies.clear();
        state.before.length = 0;
        state.after.length = 0;
    },
};

/** $user->can($ability, ...$args). */
export function can(user: User | null, ability: string | string[], ...args: unknown[]): Promise<boolean> {
    return Gate.forUser(user).check(ability, ...args);
}

/** $user->cannot(...). */
export async function cannot(user: User | null, ability: string | string[], ...args: unknown[]): Promise<boolean> {
    return !(await can(user, ability, ...args));
}
