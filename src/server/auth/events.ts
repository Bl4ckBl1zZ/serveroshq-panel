/**
 * Illuminate\Auth\Events\*: the events SessionGuard (and the throttle) fire.
 *
 *   setAuthEventDispatcher((event) => Event.dispatch(event));   // boot wiring
 *   onAuthEvent((e) => { if (e instanceof Login) ... });         // local listeners (tests)
 *
 * The events module (src/server/events) is not part of this layer: boot
 * code installs its dispatcher with `setAuthEventDispatcher`. Until then the
 * events only reach listeners added with `onAuthEvent`.
 */
import type { Request } from '@/server/http/Request';

/* eslint-disable @typescript-eslint/no-explicit-any */
type User = any;

export abstract class AuthEvent {
    static phpClass = '';
}

export class Attempting extends AuthEvent {
    static override phpClass = 'Illuminate\\Auth\\Events\\Attempting';
    constructor(
        readonly guard: string,
        readonly credentials: Record<string, unknown>,
        readonly remember: boolean,
    ) {
        super();
    }
}

export class Validated extends AuthEvent {
    static override phpClass = 'Illuminate\\Auth\\Events\\Validated';
    constructor(
        readonly guard: string,
        readonly user: User,
    ) {
        super();
    }
}

export class Login extends AuthEvent {
    static override phpClass = 'Illuminate\\Auth\\Events\\Login';
    constructor(
        readonly guard: string,
        readonly user: User,
        readonly remember: boolean,
    ) {
        super();
    }
}

export class Authenticated extends AuthEvent {
    static override phpClass = 'Illuminate\\Auth\\Events\\Authenticated';
    constructor(
        readonly guard: string,
        readonly user: User,
    ) {
        super();
    }
}

export class Failed extends AuthEvent {
    static override phpClass = 'Illuminate\\Auth\\Events\\Failed';
    constructor(
        readonly guard: string,
        readonly user: User | null,
        readonly credentials: Record<string, unknown>,
    ) {
        super();
    }
}

export class Logout extends AuthEvent {
    static override phpClass = 'Illuminate\\Auth\\Events\\Logout';
    constructor(
        readonly guard: string,
        readonly user: User | null,
    ) {
        super();
    }
}

export class CurrentDeviceLogout extends AuthEvent {
    static override phpClass = 'Illuminate\\Auth\\Events\\CurrentDeviceLogout';
    constructor(
        readonly guard: string,
        readonly user: User | null,
    ) {
        super();
    }
}

export class OtherDeviceLogout extends AuthEvent {
    static override phpClass = 'Illuminate\\Auth\\Events\\OtherDeviceLogout';
    constructor(
        readonly guard: string,
        readonly user: User,
    ) {
        super();
    }
}

/** Fired by the login throttle (Fortify's EnsureLoginIsNotThrottled / the `login` limiter). */
export class Lockout extends AuthEvent {
    static override phpClass = 'Illuminate\\Auth\\Events\\Lockout';
    constructor(readonly request: Request) {
        super();
    }
}

export type AuthEventDispatcher = (event: AuthEvent) => unknown;

const globalKey = Symbol.for('serveros.auth.events');
const g = globalThis as unknown as Record<symbol, { dispatcher: AuthEventDispatcher | null; listeners: AuthEventDispatcher[] }>;
const state = (g[globalKey] ??= { dispatcher: null, listeners: [] });

/** Install the app's event dispatcher (Event.dispatch). Pass null to remove it. */
export function setAuthEventDispatcher(dispatcher: AuthEventDispatcher | null): void {
    state.dispatcher = dispatcher;
}

/** Listen to auth events locally; returns an unsubscribe function. */
export function onAuthEvent(listener: AuthEventDispatcher): () => void {
    state.listeners.push(listener);
    return () => {
        const i = state.listeners.indexOf(listener);
        if (i >= 0) state.listeners.splice(i, 1);
    };
}

export async function dispatchAuthEvent(event: AuthEvent): Promise<void> {
    for (const l of [...state.listeners]) await l(event);
    if (state.dispatcher) await state.dispatcher(event);
}
