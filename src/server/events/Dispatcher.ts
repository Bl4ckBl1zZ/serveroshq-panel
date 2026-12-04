/**
 * The event dispatcher (Illuminate\Events\Dispatcher) and its fake
 * (Illuminate\Support\Testing\Fakes\EventFake).
 *
 *   await Event.dispatch(new WorkspaceCreated(workspace, owner));    // event(new X(...))
 *   await Event.dispatch('custom.name', [payload]);                  // string events
 *   Event.listen(DeployQueued, async (event) => { ... });
 *   Event.listen(Login, 'App\\Listeners\\RecordAccountEvents@login');
 *
 *   // tests
 *   Event.fake();                       // or Event.fake([WorkspaceCreated])
 *   Event.assertDispatched(Verified, (e) => e.user.id === user.id);
 *   Event.assertDispatched(Verified, 2);
 *   Event.assertNotDispatched(Verified);
 *   Event.assertListening(DeployQueued, 'App\\Listeners\\PointDomainsAtCloudflare');
 *
 * Events are class instances with a static `phpClass` (or string names). Listeners on a
 * parent class also hear its subclasses, as in Laravel. A listener returning `false`
 * stops the rest. Listener strings ('Class@method', or 'Class' for handle) resolve
 * through listeners/index.ts; a listener that isn't ported is skipped with a warning
 * (once per process) so the dispatching flow keeps working.
 */
import { AssertionError } from 'node:assert';
import { isNotPorted } from '@/server/http/types';
import { app } from '@/server/laravel/container';
import { Log } from '@/server/log';
import { loadListenerClass } from '@/server/listeners';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type EventClass<T extends object = any> = (abstract new (...args: any[]) => T) & { phpClass?: string };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ListenerFn = (event: any, ...payload: any[]) => unknown;
/** A closure, 'App\\Listeners\\X@method' / 'App\\Listeners\\X', or a listener class (handle()). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Listener = ListenerFn | string | (new () => { handle(event: any): unknown });
export type EventRef = string | EventClass;

export function eventName(ref: EventRef | object): string {
    if (typeof ref === 'string') return ref;
    const cls = (typeof ref === 'function' ? ref : ref.constructor) as EventClass;
    return cls.phpClass || cls.name;
}

/** The names an event object answers to: its class, then its parents (class_parents). */
function eventNames(event: object): string[] {
    const names: string[] = [];
    let cls = event.constructor as EventClass | undefined;
    while (cls && cls !== Object) {
        const name = cls.phpClass || cls.name;
        if (name && !names.includes(name)) names.push(name);
        cls = Object.getPrototypeOf(cls) as EventClass | undefined;
        if (!cls || !cls.name) break;
    }
    return names;
}

function wildcardMatches(pattern: string, name: string): boolean {
    if (!pattern.includes('*')) return pattern === name;
    const re = new RegExp('^' + pattern.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
    return re.test(name);
}

const warned = new Set<string>();

/** Forget which unported listeners were already reported (tests: resetBackgroundFakes). */
export function resetListenerWarnings(): void {
    warned.clear();
}

function isClass(fn: unknown): boolean {
    return typeof fn === 'function' && /^class[\s{]/.test(Function.prototype.toString.call(fn));
}

export function listenerLabel(listener: Listener): string {
    if (typeof listener === 'string') return listener;
    const named = listener as unknown as { phpClass?: string; name?: string };
    return named.phpClass || named.name || 'Closure';
}

export class Dispatcher {
    protected listeners = new Map<string, Listener[]>();
    protected wildcards = new Map<string, Listener[]>();

    /** Event::listen(events, listener). */
    listen(events: EventRef | EventRef[], listener: Listener): void {
        for (const e of Array.isArray(events) ? events : [events]) {
            const name = eventName(e);
            const map = name.includes('*') ? this.wildcards : this.listeners;
            map.set(name, [...(map.get(name) ?? []), listener]);
        }
    }

    /** Event::subscribe(): a subscriber's subscribe() returns { EventPhpClass: 'method' }. */
    subscribe(subscriber: { phpClass?: string; name: string } & (new () => { subscribe(events: Dispatcher): Record<string, string> | void })): void {
        const instance = new subscriber();
        const map = instance.subscribe(this);
        if (!map) return;
        const cls = subscriber.phpClass || subscriber.name;
        for (const [event, method] of Object.entries(map)) this.listen(event, `${cls}@${method}`);
    }

    hasListeners(event: EventRef): boolean {
        const name = eventName(event);
        return (this.listeners.get(name)?.length ?? 0) > 0 || [...this.wildcards.keys()].some((p) => wildcardMatches(p, name));
    }

    /** The listeners for an event name (exact, then wildcards). */
    getListeners(name: string): Listener[] {
        return this.listenersFor(name).map((l) => l.listener);
    }

    protected listenersFor(name: string): { listener: Listener; wildcard: boolean }[] {
        const out = (this.listeners.get(name) ?? []).map((listener) => ({ listener, wildcard: false }));
        for (const [pattern, list] of this.wildcards) if (wildcardMatches(pattern, name)) out.push(...list.map((listener) => ({ listener, wildcard: true })));
        return out;
    }

    /** Raw listener map (assertListening). */
    rawListeners(): Map<string, Listener[]> {
        return this.listeners;
    }

    forget(event: EventRef): void {
        const name = eventName(event);
        this.listeners.delete(name);
        this.wildcards.delete(name);
    }

    /**
     * Event::dispatch(event, payload, halt). Resolves to the listeners' responses
     * (with halt, the first non-null response).
     */
    async dispatch(event: object | string, payload: unknown[] = [], halt = false): Promise<unknown> {
        const isObject = typeof event !== 'string';
        const names = isObject ? eventNames(event) : [event];
        const args = isObject ? [event, ...payload] : payload;
        const seen = new Set<Listener>();
        const responses: unknown[] = [];
        for (const name of names) {
            for (const { listener, wildcard } of this.listenersFor(name)) {
                if (seen.has(listener)) continue;
                seen.add(listener);
                const response = await this.callListener(listener, wildcard ? [isObject ? name : event, args] : args);
                if (halt && response !== undefined && response !== null) return response;
                if (response === false) return halt ? null : responses;
                responses.push(response);
            }
        }
        return halt ? null : responses;
    }

    /** Event::until(): dispatch until a listener answers. */
    until(event: object | string, payload: unknown[] = []): Promise<unknown> {
        return this.dispatch(event, payload, true);
    }

    protected async callListener(listener: Listener, args: unknown[]): Promise<unknown> {
        if (typeof listener === 'string') {
            const [cls, method = 'handle'] = listener.split('@');
            const resolved = await loadListenerClass(cls);
            const instance = resolved ? (new resolved() as Record<string, unknown>) : null;
            const fn = instance?.[method];
            if (!instance || typeof fn !== 'function' || isNotPorted(fn)) {
                if (!warned.has(listener)) {
                    warned.add(listener);
                    Log.warning(`Event listener [${listener}] is not ported yet; skipped.`);
                }
                return undefined;
            }
            return (fn as (...a: unknown[]) => unknown).apply(instance, args);
        }
        if (isNotPorted(listener)) {
            const label = listenerLabel(listener);
            if (!warned.has(label)) {
                warned.add(label);
                Log.warning(`Event listener [${label}] is not ported yet; skipped.`);
            }
            return undefined;
        }
        if (isClass(listener)) {
            const instance = new (listener as new () => { handle(...a: unknown[]): unknown })();
            return instance.handle(...args);
        }
        // Wildcard closures receive (eventName, payload), as in Laravel.
        return (listener as (...a: unknown[]) => unknown)(...args);
    }

    // ---------------------------------------------------------------- fake

    /** The real dispatcher behind a fake (itself when not faked). */
    realDispatcher(): Dispatcher {
        return this;
    }

    /** Event::fake($eventsToFake): record (don't dispatch) those events; all when none given. */
    fake(eventsToFake: FakeFilter | FakeFilter[] = []): EventFake {
        const fake = new EventFake(this.realDispatcher(), Array.isArray(eventsToFake) ? eventsToFake : [eventsToFake]);
        app.instance('events', fake);
        return fake;
    }

    /** Event::fakeExcept([...]). */
    fakeExcept(events: EventRef | EventRef[]): EventFake {
        return this.fake().except(events);
    }

    private notFaked(): never {
        throw new Error('Events are not faked: call Event.fake() first.');
    }
    assertDispatched(_event: EventRef, _callbackOrTimes?: ((event: never, ...payload: never[]) => unknown) | number | null): void { this.notFaked(); }
    assertDispatchedTimes(_event: EventRef, _times?: number): void { this.notFaked(); }
    assertNotDispatched(_event: EventRef, _callback?: ((event: never, ...payload: never[]) => unknown) | null): void { this.notFaked(); }
    assertNothingDispatched(): void { this.notFaked(); }
    assertListening(_event: EventRef, _listener: Listener): void { this.notFaked(); }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    dispatched<T = any>(_event: EventRef, _callback?: ((event: T, ...payload: unknown[]) => unknown) | null): T[] { return this.notFaked(); }
    hasDispatched(_event: EventRef): boolean { return this.notFaked(); }
}

type FakeFilter = EventRef | ((name: string, payload: unknown[]) => boolean);

export class EventFake extends Dispatcher {
    protected events = new Map<string, unknown[][]>();
    protected eventsToDispatch: EventRef[] = [];

    constructor(
        protected readonly dispatcher: Dispatcher,
        protected eventsToFake: FakeFilter[] = [],
    ) {
        super();
    }

    override realDispatcher(): Dispatcher {
        return this.dispatcher;
    }

    /** Event::fake()->except([...]). */
    except(events: EventRef | EventRef[]): this {
        this.eventsToDispatch = Array.isArray(events) ? events : [events];
        return this;
    }

    protected shouldFakeEvent(name: string, payload: unknown[]): boolean {
        if (this.eventsToDispatch.some((e) => eventName(e) === name)) return false;
        if (this.eventsToFake.length === 0) return true;
        return this.eventsToFake.some((f) =>
            typeof f === 'function' && !isClass(f) ? (f as (n: string, p: unknown[]) => boolean)(name, payload) : eventName(f as EventRef) === name,
        );
    }

    override listen(events: EventRef | EventRef[], listener: Listener): void {
        this.dispatcher.listen(events, listener);
    }
    override hasListeners(event: EventRef): boolean {
        return this.dispatcher.hasListeners(event);
    }
    override getListeners(name: string): Listener[] {
        return this.dispatcher.getListeners(name);
    }
    override rawListeners(): Map<string, Listener[]> {
        return this.dispatcher.rawListeners();
    }
    override forget(event: EventRef): void {
        this.dispatcher.forget(event);
    }

    override async dispatch(event: object | string, payload: unknown[] = [], halt = false): Promise<unknown> {
        const name = eventName(event);
        const args = typeof event === 'string' ? payload : [event, ...payload];
        if (this.shouldFakeEvent(name, args)) {
            this.events.set(name, [...(this.events.get(name) ?? []), args]);
            return halt ? null : [];
        }
        return this.dispatcher.dispatch(event, payload, halt);
    }

    override assertDispatched(event: EventRef, callbackOrTimes: ((event: never, ...payload: never[]) => unknown) | number | null = null): void {
        if (typeof callbackOrTimes === 'number') {
            this.assertDispatchedTimes(event, callbackOrTimes);
            return;
        }
        if (this.dispatched(event, callbackOrTimes as never).length === 0) {
            throw new AssertionError({ message: `The expected [${eventName(event)}] event was not dispatched.` });
        }
    }

    override assertDispatchedTimes(event: EventRef, times = 1): void {
        const count = this.dispatched(event).length;
        if (count !== times) throw new AssertionError({ message: `The expected [${eventName(event)}] event was dispatched ${count} times instead of ${times} times.` });
    }

    override assertNotDispatched(event: EventRef, callback: ((event: never, ...payload: never[]) => unknown) | null = null): void {
        if (this.dispatched(event, callback as never).length > 0) {
            throw new AssertionError({ message: `The unexpected [${eventName(event)}] event was dispatched.` });
        }
    }

    override assertNothingDispatched(): void {
        const count = [...this.events.values()].reduce((n, list) => n + list.length, 0);
        if (count > 0) {
            throw new AssertionError({ message: `${count} unexpected events were dispatched:\n\n- ${[...this.events.keys()].join('\n- ')}\n` });
        }
    }

    override assertListening(event: EventRef, listener: Listener): void {
        const wanted = listenerLabel(listener);
        const found = this.dispatcher.getListeners(eventName(event)).some((l) => {
            if (l === listener) return true;
            const label = listenerLabel(l);
            return label === wanted || label === `${wanted}@handle` || `${label}@handle` === wanted;
        });
        if (!found) throw new AssertionError({ message: `Event [${eventName(event)}] does not have the [${wanted}] listener attached to it` });
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    override dispatched<T = any>(event: EventRef, callback: ((event: T, ...payload: unknown[]) => unknown) | null = null): T[] {
        const list = this.events.get(eventName(event)) ?? [];
        return list.filter((args) => (callback ? callback(...(args as [T, ...unknown[]])) : true)).map((args) => args[0] as T);
    }

    override hasDispatched(event: EventRef): boolean {
        return (this.events.get(eventName(event))?.length ?? 0) > 0;
    }
}
