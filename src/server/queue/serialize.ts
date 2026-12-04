/**
 * Job, mailable and notification serialisation for queue payloads
 * (Illuminate\Queue\SerializesModels + PHP's serialize() of the command object).
 *
 * Like PHP, the object's own properties are snapshotted, and restoring sets them on a
 * fresh object of the same class WITHOUT running its constructor. Values:
 *   - Eloquent models        -> { "@model": "App\\Models\\User", "id": 5 }        (restored with findOrFail)
 *   - Dates / Carbon         -> { "@date": "2026-01-01T00:00:00.000Z" }            (restored as Carbon)
 *   - class instances with a static `phpClass` (notifications, mailables, AnonymousNotifiable...)
 *                            -> { "@object": "App\\Notifications\\X", "properties": {...} }
 *   - arrays, plain objects, scalars: as JSON.
 *
 *   const data = serializeObject(job);              // { class, properties }
 *   const copy = await unserializeObject(data);     // same class, same properties, models re-fetched
 *
 * Classes are found by PHP class name: anything registered with `registerPhpClass`, any
 * class instantiated/serialised in this process (registered on the fly), then the lazy
 * loaders (`registerPhpClassLoaders`: jobs/index.ts, notifications/index.ts, mail/index.ts).
 */
import { Model, resolveMorph } from '@/server/orm/Model';
import { Carbon } from '@/server/laravel/carbon';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PhpClass = (abstract new (...args: any[]) => object) & { phpClass?: string; name: string };

const classes = new Map<string, PhpClass>();
const loaders = new Map<string, () => Promise<PhpClass | undefined>>();

/** The PHP class name of a class (static `phpClass`), or '' when it has none. */
export function phpClassOf(target: object | PhpClass): string {
    const cls = (typeof target === 'function' ? target : target.constructor) as PhpClass;
    return cls.phpClass ?? '';
}

/** Make a class restorable by its PHP class name. */
export function registerPhpClass(cls: PhpClass, name = cls.phpClass): void {
    if (name) classes.set(name, cls);
}

/** Lazy loaders, phpClass -> class (module imported on first use). */
export function registerPhpClassLoaders(map: Record<string, () => Promise<PhpClass | undefined>>): void {
    for (const [name, load] of Object.entries(map)) if (!loaders.has(name)) loaders.set(name, load);
}

export class ClassNotFoundException extends Error {
    constructor(readonly phpClass: string) {
        super(`Class "${phpClass}" not found (not ported, or missing from the class registries).`);
        this.name = 'ClassNotFoundException';
    }
}

/** Find a class by PHP class name (registered, then lazy-loaded). */
export async function resolvePhpClass(name: string): Promise<PhpClass> {
    const known = classes.get(name);
    if (known) return known;
    const load = loaders.get(name);
    const cls = load ? await load() : undefined;
    if (!cls) throw new ClassNotFoundException(name);
    classes.set(name, cls);
    return cls;
}

export interface SerializedObject {
    class: string;
    properties: Record<string, unknown>;
}

/** Properties never written to the payload (runtime handles). */
const SKIP = new Set(['__queueJob']);

export function serializeValue(value: unknown): unknown {
    if (value === null || value === undefined) return value ?? null;
    if (typeof value === 'bigint') return Number(value);
    if (typeof value !== 'object') return typeof value === 'function' ? null : value;
    if (value instanceof Model) {
        const cls = value.constructor as unknown as { phpClass?: string; name: string };
        return { '@model': cls.phpClass || `App\\Models\\${cls.name}`, id: value.getKey() };
    }
    if (value instanceof Date) return { '@date': new Date(value.getTime()).toISOString() };
    if (Array.isArray(value)) return value.map((v) => serializeValue(v));
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = serializeValue(v);
        return out;
    }
    const name = phpClassOf(value);
    if (!name) {
        throw new Error(`Cannot serialise an instance of ${(value as object).constructor?.name ?? 'object'}: give its class a static phpClass.`);
    }
    registerPhpClass(value.constructor as PhpClass);
    return { '@object': name, properties: serializeProperties(value) };
}

export function serializeProperties(object: object): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(object)) {
        if (SKIP.has(k) || typeof v === 'function') continue;
        out[k] = serializeValue(v);
    }
    return out;
}

/** Snapshot an object (job, mailable, notification) as { class, properties }. */
export function serializeObject(object: object): SerializedObject {
    const name = phpClassOf(object);
    if (!name) throw new Error(`${object.constructor.name} has no static phpClass, so it can't be queued.`);
    registerPhpClass(object.constructor as PhpClass);
    return { class: name, properties: serializeProperties(object) };
}

export class ModelNotRestoredException extends Error {}

export async function unserializeValue(value: unknown): Promise<unknown> {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return Promise.all(value.map((v) => unserializeValue(v)));
    const obj = value as Record<string, unknown>;
    if (typeof obj['@model'] === 'string' && 'id' in obj && Object.keys(obj).length === 2) {
        const cls = resolveMorph(obj['@model']);
        if (!cls) throw new ModelNotRestoredException(`Model ${obj['@model']} is not registered (registerModels).`);
        return cls.findOrFail(obj.id);
    }
    if (typeof obj['@date'] === 'string' && Object.keys(obj).length === 1) return Carbon.parse(obj['@date']);
    if (typeof obj['@object'] === 'string' && Object.keys(obj).length === 2) {
        return unserializeObject({ class: obj['@object'], properties: (obj.properties ?? {}) as Record<string, unknown> });
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) out[k] = await unserializeValue(v);
    return out;
}

/** Restore an object: same class, properties set, constructor not run (PHP unserialize). */
export async function unserializeObject<T extends object = object>(data: SerializedObject): Promise<T> {
    const cls = await resolvePhpClass(data.class);
    const object = Object.create(cls.prototype) as Record<string, unknown>;
    for (const [k, v] of Object.entries(data.properties)) object[k] = await unserializeValue(v);
    return object as T;
}
