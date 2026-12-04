/**
 * Illuminate\Testing\Fluent\AssertableJson (+ Inertia's AssertableInertia on top):
 * `has`, `where`, `count`, `missing`, `etc`, `first`, `each`... with Laravel's
 * "every property in a scope must be interacted with unless etc()" rule.
 *
 *   res.assertInertia((page) => page.component('workspace/Machines').has('machines', 2, (m) => m.where('name', 'web').etc()));
 */
import { expect } from 'vitest';

type Json = unknown;
type Obj = Record<string, unknown>;

function isArrayLike(v: unknown): v is Obj | unknown[] {
    return v !== null && typeof v === 'object';
}

/** Arr::has / Arr::get with dot notation (a literal key wins). */
export function arrGet(target: unknown, key: string | null | undefined): unknown {
    if (key === null || key === undefined || key === '') return target;
    if (isArrayLike(target) && key in (target as Obj)) return (target as Obj)[key];
    let cur: unknown = target;
    for (const part of key.split('.')) {
        if (!isArrayLike(cur) || !(part in (cur as Obj))) return undefined;
        cur = (cur as Obj)[part];
    }
    return cur;
}

export function arrHas(target: unknown, key: string): boolean {
    if (isArrayLike(target) && key in (target as Obj)) return true;
    let cur: unknown = target;
    for (const part of key.split('.')) {
        if (!isArrayLike(cur) || !(part in (cur as Obj))) return false;
        cur = (cur as Obj)[part];
    }
    return true;
}

function size(v: unknown): number {
    if (Array.isArray(v)) return v.length;
    if (isArrayLike(v)) return Object.keys(v).length;
    throw new Error('Value is not countable.');
}

/** PHP's ksort-then-assertSame on JSON-decoded arrays: objects compare without key order; {} equals []. */
export function phpSame(expected: unknown, actual: unknown): boolean {
    const norm = (v: unknown): unknown => {
        if (Array.isArray(v)) return v.length === 0 ? [] : v.map(norm);
        if (isArrayLike(v)) {
            const keys = Object.keys(v).sort();
            if (keys.length === 0) return [];
            const out: Obj = {};
            for (const k of keys) out[k] = norm((v as Obj)[k]);
            return out;
        }
        return v;
    };
    return JSON.stringify(norm(expected)) === JSON.stringify(norm(actual));
}

export class AssertableJson {
    protected interactedKeys: string[] = [];

    constructor(
        protected readonly props: Json,
        protected readonly path: string | null = null,
    ) {}

    static fromArray(data: Json): AssertableJson {
        return new AssertableJson(data);
    }

    protected dotPath(key = ''): string {
        if (this.path === null) return key;
        return [this.path, key].join('.').replace(/\.+$/, '');
    }

    protected prop(key?: string | null): unknown {
        return arrGet(this.props, key);
    }

    protected interactsWith(key: string): void {
        const prop = key.split('.')[0];
        if (!this.interactedKeys.includes(prop)) this.interactedKeys.push(prop);
    }

    /** Fails when keys in this scope were never looked at (call etc() to allow them). */
    interacted(): void {
        const keys = isArrayLike(this.prop()) ? Object.keys(this.prop() as Obj) : [];
        const extra = keys.filter((k) => !this.interactedKeys.includes(k));
        expect(extra, this.path ? `Unexpected properties were found in scope [${this.path}].` : 'Unexpected properties were found on the root level.').toEqual([]);
    }

    etc(): this {
        const p = this.prop();
        this.interactedKeys = isArrayLike(p) ? Object.keys(p) : [];
        return this;
    }

    protected newScope(props: Json, path: string): AssertableJson {
        return new AssertableJson(props, path);
    }

    protected scope(key: string, callback: (scope: AssertableJson) => unknown): this {
        const props = this.prop(key);
        const path = this.dotPath(key);
        expect(isArrayLike(props), `Property [${path}] is not scopeable.`).toBe(true);
        const scope = this.newScope(props, path);
        callback(scope);
        scope.interacted();
        return this;
    }

    count(key: string | number, length?: number): this {
        if (length === undefined) {
            const path = this.dotPath();
            expect(size(this.prop()), path ? `Property [${path}] does not have the expected size.` : 'Root level does not have the expected size.').toBe(key);
            return this;
        }
        const v = this.prop(String(key));
        expect(v === undefined ? 0 : size(v), `Property [${this.dotPath(String(key))}] does not have the expected size.`).toBe(length);
        return this;
    }

    countBetween(min: number, max: number): this {
        const n = size(this.prop());
        expect(n >= min && n <= max, `Property [${this.dotPath()}] size is not between [${min}] and [${max}].`).toBe(true);
        return this;
    }

    /**
     * has('key'), has('key', 3), has('key', scope => ...), has('key', 3, first => ...), has(3) (root count).
     */
    has(key: string | number, length?: number | ((scope: AssertableJson) => unknown), callback?: (scope: AssertableJson) => unknown): this {
        if (typeof key === 'number' && length === undefined) return this.count(key);
        const k = String(key);
        expect(arrHas(this.prop(), k), `Property [${this.dotPath(k)}] does not exist.`).toBe(true);
        this.interactsWith(k);
        if (callback) {
            return this.has(k, (scope) => {
                if (typeof length === 'number') scope.count(length);
                scope.first(callback).etc();
            });
        }
        if (typeof length === 'function') return this.scope(k, length);
        if (typeof length === 'number') return this.count(k, length);
        return this;
    }

    hasAll(...keys: (string | string[] | Record<string, number>)[]): this {
        for (const k of keys.flat()) {
            if (typeof k === 'string') this.has(k);
            else for (const [prop, n] of Object.entries(k)) this.has(prop, n);
        }
        return this;
    }

    hasAny(...keys: (string | string[])[]): this {
        const list = keys.flat();
        expect(
            list.some((k) => arrHas(this.prop(), k)),
            `None of properties [${list.join(', ')}] exist.`,
        ).toBe(true);
        list.forEach((k) => this.interactsWith(k));
        return this;
    }

    missing(key: string): this {
        expect(arrHas(this.prop(), key), `Property [${this.dotPath(key)}] was found while it was expected to be missing.`).toBe(false);
        return this;
    }

    missingAll(...keys: (string | string[])[]): this {
        for (const k of keys.flat()) this.missing(k);
        return this;
    }

    where(key: string, expected: unknown): this {
        this.has(key);
        const actual = this.prop(key);
        if (typeof expected === 'function') {
            expect((expected as (v: unknown) => unknown)(actual), `Property [${this.dotPath(key)}] was marked as invalid using a closure.`).toBe(true);
            return this;
        }
        if (!phpSame(expected, actual)) {
            expect(actual, `Property [${this.dotPath(key)}] does not match the expected value.`).toEqual(expected);
            // toEqual is looser than assertSame (e.g. {} vs []): fail explicitly if it passed.
            expect.fail(`Property [${this.dotPath(key)}] does not match the expected value.`);
        }
        return this;
    }

    whereNot(key: string, expected: unknown): this {
        this.has(key);
        const actual = this.prop(key);
        if (typeof expected === 'function') {
            expect((expected as (v: unknown) => unknown)(actual), `Property [${this.dotPath(key)}] was marked as invalid using a closure.`).toBe(false);
            return this;
        }
        expect(phpSame(expected, actual), `Property [${this.dotPath(key)}] contains a value that should be missing.`).toBe(false);
        return this;
    }

    whereNull(key: string): this {
        this.has(key);
        expect(this.prop(key), `Property [${this.dotPath(key)}] should be null.`).toBeNull();
        return this;
    }

    whereNotNull(key: string): this {
        this.has(key);
        expect(this.prop(key), `Property [${this.dotPath(key)}] should not be null.`).not.toBeNull();
        return this;
    }

    whereAll(bindings: Record<string, unknown>): this {
        for (const [k, v] of Object.entries(bindings)) this.where(k, v);
        return this;
    }

    /** PHP gettype names: string, integer, double, boolean, array, null. */
    whereType(key: string, expected: string | string[]): this {
        this.has(key);
        const actual = this.prop(key);
        const types = Array.isArray(expected) ? expected : expected.split('|');
        const t =
            actual === null
                ? 'null'
                : Array.isArray(actual) || typeof actual === 'object'
                  ? 'array'
                  : typeof actual === 'number'
                    ? Number.isInteger(actual)
                        ? 'integer'
                        : 'double'
                    : typeof actual === 'boolean'
                      ? 'boolean'
                      : 'string';
        const aliases = new Set([t, t === 'integer' ? 'int' : t, t === 'double' ? 'float' : t, t === 'boolean' ? 'bool' : t]);
        expect(
            types.some((x) => aliases.has(x.toLowerCase())),
            `Property [${this.dotPath(key)}] is not of expected type [${types.join('|')}].`,
        ).toBe(true);
        return this;
    }

    whereAllType(bindings: Record<string, string | string[]>): this {
        for (const [k, v] of Object.entries(bindings)) this.whereType(k, v);
        return this;
    }

    whereContains(key: string, expected: unknown): this {
        const actual = (this.prop(key) ?? this.prop()) as unknown;
        const list = Array.isArray(actual) ? actual : isArrayLike(actual) ? Object.values(actual) : [];
        const wanted = Array.isArray(expected) ? expected : [expected];
        const missing = wanted.filter((w) => (typeof w === 'function' ? !list.some((x) => (w as (v: unknown) => boolean)(x)) : !list.some((x) => phpSame(w, x) || (isArrayLike(x) && phpSame(w, (x as Obj)[key])))));
        expect(missing, `Property [${key}] does not contain [${missing.map(String).join(', ')}].`).toEqual([]);
        return this;
    }

    first(callback: (scope: AssertableJson) => unknown): this {
        const props = this.prop();
        const path = this.dotPath();
        expect(isArrayLike(props) && size(props) > 0, path === '' ? 'Cannot scope directly onto the first element of the root level because it is empty.' : `Cannot scope directly onto the first element of property [${path}] because it is empty.`).toBe(true);
        const key = Object.keys(props as Obj)[0];
        this.interactsWith(key);
        return this.scope(key, callback);
    }

    each(callback: (scope: AssertableJson) => unknown): this {
        const props = this.prop();
        const path = this.dotPath();
        expect(isArrayLike(props) && size(props) > 0, path === '' ? 'Cannot scope directly onto each element of the root level because it is empty.' : `Cannot scope directly onto each element of property [${path}] because it is empty.`).toBe(true);
        for (const key of Object.keys(props as Obj)) {
            this.interactsWith(key);
            this.scope(key, callback);
        }
        return this;
    }

    when(condition: unknown, callback: (self: this) => unknown, otherwise?: (self: this) => unknown): this {
        if (condition) callback(this);
        else otherwise?.(this);
        return this;
    }

    tap(callback: (self: this) => unknown): this {
        callback(this);
        return this;
    }

    /** dd()/dump() equivalents. */
    dump(key?: string): this {
        console.log(JSON.stringify(this.prop(key), null, 2));
        return this;
    }

    toArray(): unknown {
        return this.props;
    }

    /** The value at a key (read access for assertions written as expect()). */
    get(key?: string): unknown {
        return this.prop(key);
    }
}

export interface InertiaPageLike {
    component: string;
    props: Record<string, unknown>;
    url: string;
    version: string | null;
    flash?: Record<string, unknown>;
    deferredProps?: Record<string, string[]>;
    clearHistory?: boolean;
    encryptHistory?: boolean;
}

/** Inertia\Testing\AssertableInertia. */
export class AssertableInertia extends AssertableJson {
    constructor(
        readonly page: InertiaPageLike,
        props: Json = page.props,
        path: string | null = null,
    ) {
        super(props, path);
    }

    protected override newScope(props: Json, path: string): AssertableJson {
        return new AssertableJson(props, path);
    }

    /** Assert the component name. (Laravel also checks the page file exists; the React pages are ported separately, so this does not.) */
    component(value: string): this {
        expect(this.page.component, 'Unexpected Inertia page component.').toBe(value);
        return this;
    }

    url(value: string): this {
        expect(this.page.url, 'Unexpected Inertia page url.').toBe(value);
        return this;
    }

    version(value: string): this {
        expect(this.page.version, 'Unexpected Inertia asset version.').toBe(value);
        return this;
    }

    hasFlash(key: string, ...expected: unknown[]): this {
        assertFlashHas(this.page.flash ?? {}, key, ...expected);
        return this;
    }

    missingFlash(key: string): this {
        assertFlashMissing(this.page.flash ?? {}, key);
        return this;
    }

    /** Deferred groups declared on the page. */
    deferredProps(): Record<string, string[]> {
        return this.page.deferredProps ?? {};
    }
}

export function assertFlashHas(flash: Record<string, unknown>, key: string, ...expected: unknown[]): void {
    expect(arrHas(flash, key), `Inertia Flash Data is missing key [${key}].`).toBe(true);
    if (expected.length) {
        const actual = arrGet(flash, key);
        if (typeof expected[0] === 'function') expect((expected[0] as (v: unknown) => unknown)(actual), `Inertia Flash Data [${key}] was marked as invalid using a closure.`).toBe(true);
        else expect(phpSame(expected[0], actual), `Inertia Flash Data [${key}] does not match expected value: ${JSON.stringify(actual)}`).toBe(true);
    }
}

export function assertFlashMissing(flash: Record<string, unknown>, key: string): void {
    expect(arrHas(flash, key), `Inertia Flash Data has unexpected key [${key}].`).toBe(false);
}
