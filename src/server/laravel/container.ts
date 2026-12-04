/**
 * A tiny service container: the seam that facades (Queue, Mail, Event, Http,
 * Notification, Storage, Cache...) resolve through, so tests can swap in fakes
 * with `app.instance(key, fake)` and reset everything with `app.flush()`.
 *
 *   export const Queue = facade('queue', () => new QueueManager());
 *   Queue.fake();            // facade helpers call app.instance('queue', new QueueFake())
 */

type Factory<T> = () => T;

class Container {
    private instances = new Map<string, unknown>();
    private factories = new Map<string, Factory<unknown>>();

    /** Register a shared binding resolved lazily once (Laravel `singleton`). */
    singleton<T>(key: string, factory: Factory<T>): void {
        this.factories.set(key, factory);
        this.instances.delete(key);
    }

    /** Put a ready instance in the container (Laravel `instance`): how fakes are installed. */
    instance<T>(key: string, value: T): T {
        this.instances.set(key, value);
        return value;
    }

    bound(key: string): boolean {
        return this.instances.has(key) || this.factories.has(key);
    }

    make<T>(key: string, fallback?: Factory<T>): T {
        if (this.instances.has(key)) return this.instances.get(key) as T;
        const factory = (this.factories.get(key) as Factory<T> | undefined) ?? fallback;
        if (!factory) throw new Error(`Target [${key}] is not bound in the container.`);
        const value = factory();
        this.instances.set(key, value);
        return value;
    }

    forgetInstance(key: string): void {
        this.instances.delete(key);
    }

    /** Drops every resolved instance (fakes included). Factories stay registered. */
    forgetInstances(): void {
        this.instances.clear();
    }
}

const globalKey = Symbol.for('serveros.container');
const g = globalThis as unknown as Record<symbol, Container | undefined>;

/** The application container. One per process (survives Next.js dev HMR). */
export const app: Container = g[globalKey] ?? (g[globalKey] = new Container());

export type FacadeOf<T extends object> = T & {
    /** The object calls are forwarded to right now (the real service or a fake). */
    getFacadeRoot(): T;
    /** Replace the root, e.g. with a fake. */
    swap(instance: T): void;
};

/**
 * Build a facade: a stable import whose calls go to whatever the container holds
 * under `key`. Default implementation comes from `factory`.
 */
export function facade<T extends object>(key: string, factory: Factory<T>): FacadeOf<T> {
    if (!app.bound(key)) app.singleton(key, factory);
    const root = () => app.make<T>(key, factory);
    return new Proxy({} as FacadeOf<T>, {
        get(_t, prop) {
            if (prop === 'getFacadeRoot') return root;
            if (prop === 'swap') return (instance: T) => app.instance(key, instance);
            const target = root() as Record<string | symbol, unknown>;
            const value = target[prop];
            return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
        has(_t, prop) {
            return prop in (root() as object);
        },
    });
}
