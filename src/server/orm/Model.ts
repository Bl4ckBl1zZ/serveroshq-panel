/**
 * A light Eloquent: active-record models over Kysely.
 *
 *   export interface User extends UserAttributes {}          // typed attributes (declaration merge)
 *   export class User extends Model {
 *       static override table = 'users';
 *       static override fillable = ['name', 'email', 'password'];
 *       static override hidden = ['password', 'remember_token'];
 *       static override casts = { email_verified_at: 'datetime', password: 'hashed' } as const;
 *       workspaces() { return this.belongsToMany(Workspace, 'user_workspace'); }
 *   }
 *
 *   const user = await User.findOrFail(1);
 *   user.name = 'Ada'; await user.save();
 *   const workspaces = await user.workspaces();              // like $user->workspaces
 *   await User.query().where('is_admin', true).with('workspaces').get();
 *
 * Attribute access goes through a Proxy: reading `model.foo` returns the cast
 * value of attribute `foo` (or an accessor); writing sets it through casts and
 * mutators. Subclasses must use `declare` for attribute fields (never class
 * fields), or the field would shadow the attribute. Columns whose names clash
 * with members (`then`, `key`, `refresh`, `connection`) are read with
 * `getAttribute('then')`.
 */
import crypto from 'node:crypto';
import { sql } from 'kysely';
import { driver } from '@/server/db';
import { rawDb as db } from './db';
import { now } from '@/server/laravel/clock';
import { Builder, ModelNotFoundException, parseEager, snake, type EagerTree, type ModelStatic, type QueryCallback } from './Builder';
import { currentExtensions } from '@/server/support/Extensions/bridge';
import { castGet, castSerialize, castSet, fromDateTime, originalIsEquivalent, type CastType } from './casts';
import { BelongsTo, BelongsToMany, HasMany, HasOne, MorphMany, MorphOne, MorphTo, MorphToMany } from './relations';

export type ModelEvent = 'retrieved' | 'creating' | 'created' | 'updating' | 'updated' | 'saving' | 'saved' | 'deleting' | 'deleted';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ModelListener<M = any> = (model: M) => unknown;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ModelClass<M extends Model = Model> = (new (attributes?: Record<string, unknown>) => M) & Omit<typeof Model, 'prototype'> & { [key: string]: any };

export class MassAssignmentException extends Error {}

/** Own static of the base Model (every copy of it): `x instanceof Model` across bundles. */
const MODEL_BASE = Symbol.for('serveros.orm.Model');

type Attributes = Record<string, unknown>;

const registry = {
    /** PHP class name -> model class. */
    byPhpClass: new Map<string, ModelClass>(),
    /** Relation::morphMap aliases. */
    morphMap: new Map<string, ModelClass>(),
    booted: new Set<unknown>(),
    listeners: new Map<unknown, Map<ModelEvent, ModelListener[]>>(),
    globalScopes: new Map<unknown, Record<string, QueryCallback>>(),
    eventsDisabled: 0,
    unguarded: 0,
};

/** Relation::morphMap(['machine' => Machine::class, ...]). */
export function morphMap(map: Record<string, ModelClass>): void {
    for (const [alias, cls] of Object.entries(map)) registry.morphMap.set(alias, cls);
}

/** Make model classes resolvable by PHP class name (morph types stored as 'App\\Models\\X'). */
export function registerModels(classes: ModelClass[]): void {
    for (const cls of classes) registry.byPhpClass.set(cls.phpClass ?? `App\\Models\\${cls.name}`, cls);
}

export function resolveMorph(type: string): ModelClass | undefined {
    return registry.morphMap.get(type) ?? registry.byPhpClass.get(type);
}

/** Laravel's Str::snake for relation keys in toArray(). */
const relationKey = (name: string) => snake(name);

export class Model {
    // ------------------------------------------------------------ static configuration
    static table = '';
    static primaryKey = 'id';
    static keyType: 'int' | 'string' = 'int';
    static incrementing = true;
    static timestamps = true;
    static CREATED_AT: string | null = 'created_at';
    static UPDATED_AT: string | null = 'updated_at';
    static fillable: readonly string[] = [];
    static guarded: readonly string[] = ['*'];
    static hidden: readonly string[] = [];
    static visible: readonly string[] = [];
    static appends: readonly string[] = [];
    static casts: Readonly<Record<string, CastType>> = {};
    /** Relations always eager loaded (Eloquent's $with). */
    static defaultWith: readonly string[] = [];
    /** Default attribute values ($attributes). */
    static attributeDefaults: Readonly<Attributes> = {};
    /** HasUuids / HasUlids: which columns get a generated id on create. */
    static uniqueIds: { type: 'uuid' | 'ulid'; columns: readonly string[] } | null = null;
    /** Computed attributes (Attribute::get / getFooAttribute). Used by appends and property reads. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    static accessors: Readonly<Record<string, (model: any) => unknown>> = {};
    /** Attribute mutators (Attribute::set / setFooAttribute): return the value to store. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    static mutators: Readonly<Record<string, (model: any, value: unknown) => unknown>> = {};
    /** Local scopes (scopeFoo): `Model.query().scope('foo', ...args)`. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    static scopes: Record<string, (query: any, ...args: any[]) => unknown> = {};
    /** The PHP class, for morph types and messages. */
    static phpClass = '';
    /** getRouteKeyName() when it isn't the primary key. */
    static routeKeyName: string | null = null;
    /** `$dateFormat`: how datetimes are stored when not 'Y-m-d H:i:s' (e.g. 'Y-m-d H:i:s.u'). */
    static dateFormat: string | null = null;

    /** Marks the base class, so another copy of it is recognised (see Symbol.hasInstance). */
    static readonly [MODEL_BASE] = true;

    /**
     * `instanceof` that holds across copies of the server code. A production build gives each
     * route bundle (the proxy, the dispatcher, the page render) its own copy of the modules, while
     * listeners and singletons live on globalThis: a User made by one copy reached a listener that
     * checks `instanceof User` with another copy, and the check missed (no sign-in was recorded).
     * The real prototype chain decides first; then the same PHP class along the chain counts.
     */
    static [Symbol.hasInstance](value: unknown): boolean {
        if (Function.prototype[Symbol.hasInstance].call(this, value)) return true;
        if (typeof value !== 'object' || value === null) return false;
        const base = Object.prototype.hasOwnProperty.call(this, MODEL_BASE);
        const want = this.phpClass;
        if (!base && !want) return false;
        for (let proto = Object.getPrototypeOf(value) as object | null; proto !== null; proto = Object.getPrototypeOf(proto) as object | null) {
            const ctor: unknown = (proto as { constructor?: unknown }).constructor;
            if (typeof ctor !== 'function') continue;
            if (base ? Object.prototype.hasOwnProperty.call(ctor, MODEL_BASE) : Object.prototype.hasOwnProperty.call(ctor, 'phpClass') && (ctor as { phpClass?: string }).phpClass === want) return true;
        }
        return false;
    }

    // ------------------------------------------------------------ instance state
    attributes: Attributes = {};
    original: Attributes = {};
    changes: Attributes = {};
    previous: Attributes = {};
    relations: Record<string, unknown> = {};
    exists = false;
    wasRecentlyCreated = false;
    protected instanceHidden: string[] | null = null;
    protected instanceVisible: string[] | null = null;
    protected instanceAppends: string[] | null = null;
    protected decryptCache: Map<string, string> | null = null;

    constructor(attributes: Attributes = {}) {
        const cls = this.constructor as ModelClass;
        cls.bootIfNotBooted();
        this.attributes = {};
        for (const [k, v] of Object.entries(cls.attributeDefaults)) this.attributes[k] = v;
        this.syncOriginal();
        this.fill(attributes);
        return new Proxy(this, {
            get(target, prop, receiver) {
                if (typeof prop === 'symbol' || prop in target) return Reflect.get(target, prop, receiver);
                if (prop === 'then') return undefined; // never look like a promise
                // Through the proxy, so accessors (`static accessors`) read other attributes as properties.
                return (receiver as Model).getAttribute(prop);
            },
            set(target, prop, value) {
                if (typeof prop === 'symbol' || prop in target) return Reflect.set(target, prop, value);
                target.setAttribute(prop, value);
                return true;
            },
            has(target, prop) {
                return prop in target || (typeof prop === 'string' && prop in target.attributes);
            },
        });
    }

    // ------------------------------------------------------------ booting & events

    /** Override to register hooks: `this.creating(m => ...)`, `this.addGlobalScope(...)`. */
    protected static booted(): void {}

    static bootIfNotBooted(): void {
        if (registry.booted.has(this)) return;
        registry.booted.add(this);
        this.booted();
    }

    static on<M extends Model>(this: ModelClass<M>, event: ModelEvent, listener: ModelListener<M>): void {
        let map = registry.listeners.get(this);
        if (!map) registry.listeners.set(this, (map = new Map()));
        map.set(event, [...(map.get(event) ?? []), listener]);
    }
    static retrieved<M extends Model>(this: ModelClass<M>, fn: ModelListener<M>) { this.on('retrieved', fn); }
    static creating<M extends Model>(this: ModelClass<M>, fn: ModelListener<M>) { this.on('creating', fn); }
    static created<M extends Model>(this: ModelClass<M>, fn: ModelListener<M>) { this.on('created', fn); }
    static updating<M extends Model>(this: ModelClass<M>, fn: ModelListener<M>) { this.on('updating', fn); }
    static updated<M extends Model>(this: ModelClass<M>, fn: ModelListener<M>) { this.on('updated', fn); }
    static saving<M extends Model>(this: ModelClass<M>, fn: ModelListener<M>) { this.on('saving', fn); }
    static saved<M extends Model>(this: ModelClass<M>, fn: ModelListener<M>) { this.on('saved', fn); }
    static deleting<M extends Model>(this: ModelClass<M>, fn: ModelListener<M>) { this.on('deleting', fn); }
    static deleted<M extends Model>(this: ModelClass<M>, fn: ModelListener<M>) { this.on('deleted', fn); }

    /** Fire `retrieved` for models just read from the database (Laravel fires it in newFromBuilder). */
    static async fireRetrieved(models: Model[]): Promise<void> {
        if (models.length === 0 || registry.eventsDisabled > 0) return;
        let listened = false;
        for (let cls: unknown = models[0].constructor; cls && cls !== Model; cls = Object.getPrototypeOf(cls)) {
            if (registry.listeners.get(cls)?.get('retrieved')?.length) listened = true;
        }
        if (!listened) return;
        for (const model of models) await model.fireModelEvent('retrieved');
    }

    /** Remove all listeners registered for this class (tests). Booting runs again on next use. */
    static flushEventListeners(): void {
        registry.listeners.delete(this);
        registry.booted.delete(this);
    }

    static async withoutEvents<T>(fn: () => Promise<T>): Promise<T> {
        registry.eventsDisabled++;
        try {
            return await fn();
        } finally {
            registry.eventsDisabled--;
        }
    }

    /** Fire listeners; a listener returning `false` halts "-ing" events. */
    protected async fireModelEvent(event: ModelEvent): Promise<boolean> {
        if (registry.eventsDisabled > 0) return true;
        // Walk up the class chain so a parent class's listeners apply to subclasses.
        let cls: unknown = this.constructor;
        while (cls && cls !== Model) {
            for (const listener of registry.listeners.get(cls)?.get(event) ?? []) {
                if ((await listener(this)) === false && event.endsWith('ing')) return false;
            }
            cls = Object.getPrototypeOf(cls);
        }
        return true;
    }

    static addGlobalScope(name: string, scope: QueryCallback): void {
        registry.globalScopes.set(this, { ...(registry.globalScopes.get(this) ?? {}), [name]: scope });
    }

    static globalScopes(): Record<string, QueryCallback> {
        this.bootIfNotBooted();
        return registry.globalScopes.get(this) ?? {};
    }

    // ------------------------------------------------------------ static query API

    static query<M extends Model>(this: ModelClass<M>): Builder<M> {
        this.bootIfNotBooted();
        return new Builder<M>(this as unknown as ModelStatic<M>);
    }

    static where<M extends Model>(this: ModelClass<M>, column: string | Attributes | ((q: Builder<M>) => unknown), operatorOrValue?: unknown, value?: unknown): Builder<M> {
        const q = this.query();
        return arguments.length >= 3 ? q.where(column as string, operatorOrValue, value) : q.where(column as string, operatorOrValue);
    }

    static whereIn<M extends Model>(this: ModelClass<M>, column: string, values: readonly unknown[]): Builder<M> {
        return this.query().whereIn(column, values);
    }

    static with<M extends Model>(this: ModelClass<M>, ...relations: (string | Record<string, QueryCallback | null>)[]): Builder<M> {
        return this.query().with(...relations);
    }

    static async all<M extends Model>(this: ModelClass<M>): Promise<M[]> {
        return this.query().get();
    }

    static async find<M extends Model>(this: ModelClass<M>, id: unknown): Promise<M | null> {
        if (id === null || id === undefined) return null;
        return this.query().find(id);
    }

    static async findOrFail<M extends Model>(this: ModelClass<M>, id: unknown): Promise<M> {
        return this.query().findOrFail(id);
    }

    static async findMany<M extends Model>(this: ModelClass<M>, ids: readonly unknown[]): Promise<M[]> {
        return this.query().findMany(ids);
    }

    static async first<M extends Model>(this: ModelClass<M>): Promise<M | null> {
        return this.query().first();
    }

    static async count<M extends Model>(this: ModelClass<M>): Promise<number> {
        return this.query().count();
    }

    static async create<M extends Model>(this: ModelClass<M>, attributes: Attributes = {}): Promise<M> {
        const model = new this(attributes);
        await model.save();
        return model;
    }

    static async forceCreate<M extends Model>(this: ModelClass<M>, attributes: Attributes = {}): Promise<M> {
        const model = new this();
        model.forceFill(attributes);
        await model.save();
        return model;
    }

    /** Create without firing model events (createQuietly). */
    static async createQuietly<M extends Model>(this: ModelClass<M>, attributes: Attributes = {}): Promise<M> {
        return Model.withoutEvents(() => this.create(attributes));
    }

    static async firstOrCreate<M extends Model>(this: ModelClass<M>, search: Attributes, values: Attributes = {}): Promise<M> {
        return this.query().firstOrCreate(search, values);
    }

    static async firstOrNew<M extends Model>(this: ModelClass<M>, search: Attributes, values: Attributes = {}): Promise<M> {
        return this.query().firstOrNew(search, values);
    }

    static async updateOrCreate<M extends Model>(this: ModelClass<M>, search: Attributes, values: Attributes = {}): Promise<M> {
        return this.query().updateOrCreate(search, values);
    }

    /** Delete by id(s), firing model events per model. */
    static async destroy<M extends Model>(this: ModelClass<M>, ids: unknown): Promise<number> {
        const list = Array.isArray(ids) ? ids : [ids];
        let count = 0;
        for (const m of await this.query().findMany(list)) if (await m.delete()) count++;
        return count;
    }

    static async unguarded<T>(fn: () => Promise<T>): Promise<T> {
        registry.unguarded++;
        try {
            return await fn();
        } finally {
            registry.unguarded--;
        }
    }

    /** Rows -> existing models (newFromBuilder). */
    static hydrate<M extends Model>(this: ModelClass<M>, rows: Attributes[]): M[] {
        return rows.map((row) => {
            const model = new this();
            model.setRawAttributes(row, true);
            model.exists = true;
            return model;
        });
    }

    static async eagerLoadRelations(models: Model[], tree: EagerTree): Promise<void> {
        if (models.length === 0) return;
        for (const [name, { constraint, nested }] of Object.entries(tree)) {
            const first = models[0] as unknown as Record<string, unknown>;
            const fn = first[name];
            if (typeof fn !== 'function') throw new Error(`Call to undefined relationship [${name}] on model [${models[0].constructor.name}].`);
            const relation = (fn as () => { eagerLoadAndMatch(m: Model[], n: string, c: QueryCallback | null, t: EagerTree): Promise<void> }).call(first);
            await relation.eagerLoadAndMatch(models, name, constraint, nested);
        }
    }

    // ------------------------------------------------------------ keys & identity

    get cls(): ModelClass<this> {
        return this.constructor as ModelClass<this>;
    }

    getTable(): string {
        return this.cls.table;
    }

    getKeyName(): string {
        return this.cls.primaryKey;
    }

    getKey(): unknown {
        return this.getAttribute(this.cls.primaryKey);
    }

    getRouteKeyName(): string {
        return this.cls.routeKeyName ?? this.cls.primaryKey;
    }

    getRouteKey(): unknown {
        return this.getAttribute(this.getRouteKeyName());
    }

    /** Morph alias if mapped (Relation::morphMap), else the PHP class name. */
    getMorphClass(): string {
        for (const [alias, cls] of registry.morphMap) if (cls === this.constructor) return alias;
        return this.cls.phpClass || `App\\Models\\${this.constructor.name}`;
    }

    /** Same table and key. */
    is(other: Model | null | undefined): boolean {
        return !!other && other.getTable() === this.getTable() && String(other.getKey()) === String(this.getKey());
    }

    isNot(other: Model | null | undefined): boolean {
        return !this.is(other);
    }

    // ------------------------------------------------------------ attributes

    /**
     * getCasts(): the casts packages add for their columns (Extensions::addModelCasts) first, then
     * the key and timestamps, then the model's own, so the panel's always win.
     */
    getCasts(): Record<string, CastType> {
        const cls = this.cls;
        const packaged = currentExtensions()?.modelCasts(cls.phpClass || `App\\Models\\${cls.name}`) as Record<string, CastType> | undefined;
        const casts: Record<string, CastType> = packaged ? { ...packaged } : {};
        if (cls.incrementing && cls.keyType === 'int') casts[cls.primaryKey] = 'int';
        if (cls.timestamps) {
            if (cls.CREATED_AT) casts[cls.CREATED_AT] = 'datetime';
            if (cls.UPDATED_AT) casts[cls.UPDATED_AT] = 'datetime';
        }
        return { ...casts, ...cls.casts };
    }

    /** Read one cast without rebuilding the complete map for every attribute. */
    private castFor(key: string): CastType | undefined {
        if (this.getCasts !== Model.prototype.getCasts) return this.getCasts()[key];
        const cls = this.cls;
        if (Object.hasOwn(cls.casts, key)) return cls.casts[key];
        if (cls.timestamps && key && (key === cls.CREATED_AT || key === cls.UPDATED_AT)) return 'datetime';
        if (cls.incrementing && cls.keyType === 'int' && key === cls.primaryKey) return 'int';
        return currentExtensions()?.modelCasts(cls.phpClass || `App\\Models\\${cls.name}`)[key] as CastType | undefined;
    }

    /** What this model has decrypted so far; only a model with an encrypted attribute read gets a map. */
    private decrypted(cast: CastType): Map<string, string> | undefined {
        return typeof cast === 'string' && cast.startsWith('encrypted') ? (this.decryptCache ??= new Map()) : undefined;
    }

    hasCast(key: string): boolean {
        return key in this.getCasts();
    }

    /**
     * The cast/accessor value of an attribute (`$model->foo`). Like Eloquent, an
     * attribute that was never set (e.g. a column left to its database default
     * right after create()) reads as null.
     */
    getAttribute(key: string): unknown {
        const cls = this.cls;
        if (key in cls.accessors) return cls.accessors[key](this);
        if (key in this.attributes) {
            const cast = this.castFor(key);
            const raw = this.attributes[key];
            return cast === undefined ? raw : castGet(this, key, cast, raw, this.attributes, this.decrypted(cast));
        }
        if (key in this.relations) return this.relations[key];
        return null;
    }

    /** Typed attribute read for columns whose names clash with members (e.g. `then`). */
    attr<T = unknown>(key: string): T {
        return this.getAttribute(key) as T;
    }

    /** The raw stored value (`getAttributes()[key]`). */
    getRawAttribute(key: string): unknown {
        return this.attributes[key];
    }

    getAttributes(): Attributes {
        return { ...this.attributes };
    }

    setAttribute(key: string, value: unknown): this {
        const cls = this.cls;
        if (key in cls.mutators) {
            this.attributes[key] = cls.mutators[key](this, value);
            return this;
        }
        const cast = this.getCasts()[key];
        if (cast !== undefined) {
            this.attributes[key] = castSet(this, key, cast, value, this.attributes);
        } else if (value instanceof Date) {
            this.attributes[key] = fromDateTime(value, cls.dateFormat);
        } else {
            this.attributes[key] = value;
        }
        return this;
    }

    setRawAttributes(attributes: Attributes, sync = false): this {
        this.attributes = { ...attributes };
        if (sync) this.syncOriginal();
        return this;
    }

    isFillable(key: string): boolean {
        if (registry.unguarded > 0) return true;
        const { fillable, guarded } = this.cls;
        if (fillable.includes(key)) return true;
        if (guarded.includes('*')) return false;
        if (fillable.length > 0 && !fillable.includes(key)) return false;
        return !guarded.includes(key) && !key.startsWith('_');
    }

    totallyGuarded(): boolean {
        return this.cls.fillable.length === 0 && this.cls.guarded.includes('*') && registry.unguarded === 0;
    }

    /** Mass assignment honouring $fillable / $guarded. */
    fill(attributes: Attributes): this {
        for (const [key, value] of Object.entries(attributes)) {
            if (this.isFillable(key)) this.setAttribute(key, value);
            else if (this.totallyGuarded()) {
                throw new MassAssignmentException(`Add [${key}] to fillable property to allow mass assignment on [${this.cls.phpClass || this.constructor.name}].`);
            }
        }
        return this;
    }

    forceFill(attributes: Attributes): this {
        for (const [key, value] of Object.entries(attributes)) this.setAttribute(key, value);
        return this;
    }

    // ------------------------------------------------------------ dirty tracking

    syncOriginal(): this {
        this.original = { ...this.attributes };
        return this;
    }

    /** syncOriginalAttribute(s): the original of these attributes becomes what they are now. */
    syncOriginalAttribute(...keys: (string | string[])[]): this {
        for (const key of keys.flat()) {
            if (key in this.attributes) this.original[key] = this.attributes[key];
            else delete this.original[key];
        }
        return this;
    }

    syncChanges(): this {
        this.changes = this.getDirty();
        this.previous = Object.fromEntries(Object.keys(this.changes).filter((k) => k in this.original).map((k) => [k, this.original[k]]));
        return this;
    }

    getOriginal(key?: string): unknown {
        if (key === undefined) return { ...this.original };
        const cast = this.getCasts()[key];
        const raw = this.original[key];
        return cast === undefined ? raw : castGet(this, key, cast, raw, this.original, this.decrypted(cast));
    }

    getRawOriginal(key?: string): unknown {
        return key === undefined ? { ...this.original } : this.original[key];
    }

    getDirty(): Attributes {
        const dirty: Attributes = {};
        const casts = this.getCasts();
        for (const [key, value] of Object.entries(this.attributes)) {
            if (!(key in this.original) || !originalIsEquivalent(casts[key], value, this.original[key])) dirty[key] = value;
        }
        return dirty;
    }

    isDirty(...keys: (string | string[])[]): boolean {
        const dirty = this.getDirty();
        const list = keys.flat();
        return list.length === 0 ? Object.keys(dirty).length > 0 : list.some((k) => k in dirty);
    }

    isClean(...keys: (string | string[])[]): boolean {
        return !this.isDirty(...keys);
    }

    wasChanged(...keys: (string | string[])[]): boolean {
        const list = keys.flat();
        return list.length === 0 ? Object.keys(this.changes).length > 0 : list.some((k) => k in this.changes);
    }

    getChanges(): Attributes {
        return { ...this.changes };
    }

    /** Model::getPrevious(): the raw values the last save changed, as they were before it. */
    getPrevious(): Attributes {
        return { ...this.previous };
    }

    // ------------------------------------------------------------ persistence

    protected freshTimestamp() {
        return now();
    }

    protected updateTimestamps(): void {
        const cls = this.cls;
        if (!cls.timestamps) return;
        const stamp = this.freshTimestamp();
        if (cls.UPDATED_AT && !this.isDirty(cls.UPDATED_AT)) this.setAttribute(cls.UPDATED_AT, stamp);
        if (!this.exists && cls.CREATED_AT && !this.isDirty(cls.CREATED_AT)) this.setAttribute(cls.CREATED_AT, stamp);
    }

    protected newUniqueId(type: 'uuid' | 'ulid'): string {
        return type === 'ulid' ? ulid() : uuid7();
    }

    /** INSERT or UPDATE, firing saving/creating/updating/... events. */
    async save(): Promise<boolean> {
        if (!(await this.fireModelEvent('saving'))) return false;
        let saved: boolean;
        if (this.exists) {
            saved = this.isDirty() ? await this.performUpdate() : true;
        } else {
            saved = await this.performInsert();
        }
        if (saved) {
            await this.fireModelEvent('saved');
            this.syncOriginal();
        }
        return saved;
    }

    async saveQuietly(): Promise<boolean> {
        return Model.withoutEvents(() => this.save());
    }

    async saveOrFail(): Promise<boolean> {
        return this.save();
    }

    protected async performInsert(): Promise<boolean> {
        if (!(await this.fireModelEvent('creating'))) return false;
        const cls = this.cls;
        if (cls.uniqueIds) {
            for (const col of cls.uniqueIds.columns) if (this.attributes[col] === undefined || this.attributes[col] === null) this.attributes[col] = this.newUniqueId(cls.uniqueIds.type);
        }
        this.updateTimestamps();
        const values = { ...this.attributes };
        const pk = cls.primaryKey;
        if (cls.incrementing && (values[pk] === undefined || values[pk] === null)) {
            delete values[pk];
            const id = await insertGetId(cls.table, values, pk);
            this.attributes[pk] = id;
        } else {
            await db().insertInto(cls.table).values(values as never).execute();
        }
        this.exists = true;
        this.wasRecentlyCreated = true;
        await this.fireModelEvent('created');
        return true;
    }

    protected async performUpdate(): Promise<boolean> {
        if (!(await this.fireModelEvent('updating'))) return false;
        this.updateTimestamps();
        const dirty = this.getDirty();
        if (Object.keys(dirty).length > 0) {
            await db()
                .updateTable(this.getTable())
                .set(dirty as never)
                .where(this.getKeyName() as never, '=', (this.original[this.getKeyName()] ?? this.getKey()) as never)
                .execute();
            this.syncChanges();
            await this.fireModelEvent('updated');
        }
        return true;
    }

    /** fill() + save(). Returns false when the model does not exist. */
    async update(attributes: Attributes = {}): Promise<boolean> {
        if (!this.exists) return false;
        return this.fill(attributes).save();
    }

    async updateQuietly(attributes: Attributes = {}): Promise<boolean> {
        return Model.withoutEvents(() => this.update(attributes));
    }

    async forceUpdate(attributes: Attributes): Promise<boolean> {
        if (!this.exists) return false;
        return this.forceFill(attributes).save();
    }

    async delete(): Promise<boolean> {
        if (!this.exists) return false;
        if (!(await this.fireModelEvent('deleting'))) return false;
        await db()
            .deleteFrom(this.getTable())
            .where(this.getKeyName() as never, '=', this.getKey() as never)
            .execute();
        this.exists = false;
        await this.fireModelEvent('deleted');
        return true;
    }

    async deleteQuietly(): Promise<boolean> {
        return Model.withoutEvents(() => this.delete());
    }

    /** Update updated_at (or the given column) and save. */
    async touch(column?: string): Promise<boolean> {
        const col = column ?? this.cls.UPDATED_AT;
        if (!col) return false;
        this.setAttribute(col, this.freshTimestamp());
        return this.save();
    }

    /** Atomic increment on this row; the attribute is updated without becoming dirty. */
    async increment(column: string, amount = 1, extra: Attributes = {}): Promise<number> {
        return this.incrementOrDecrement(column, amount, extra);
    }

    async decrement(column: string, amount = 1, extra: Attributes = {}): Promise<number> {
        return this.incrementOrDecrement(column, -amount, extra);
    }

    protected async incrementOrDecrement(column: string, amount: number, extra: Attributes): Promise<number> {
        const q = this.cls.query().whereKey(this.getKey());
        const affected = await q.update({ ...extra, [column]: sql`${sql.ref(column)} + ${amount}` });
        this.attributes[column] = Number(this.attributes[column] ?? 0) + amount;
        this.forceFill(extra);
        if (this.cls.timestamps && this.cls.UPDATED_AT) this.setAttribute(this.cls.UPDATED_AT, this.freshTimestamp());
        this.syncOriginal();
        return affected;
    }

    /** Reload attributes (and loaded relations) from the database. */
    async refresh(): Promise<this> {
        if (!this.exists) return this;
        const fresh = await this.cls.query().withoutGlobalScopes().findOrFail(this.getKey());
        this.setRawAttributes(fresh.attributes, true);
        const loaded = Object.keys(this.relations).filter((r) => typeof (this as unknown as Record<string, unknown>)[r] === 'function');
        if (loaded.length) await this.load(...loaded);
        return this;
    }

    /** A new instance from the database (null if it was deleted). */
    async fresh(...withRelations: string[]): Promise<this | null> {
        if (!this.exists) return null;
        const q = this.cls.query().whereKey(this.getKey());
        if (withRelations.length) q.with(...withRelations);
        return (await q.first()) as this | null;
    }

    /** A copy without the key and timestamps (replicate). */
    replicate(except: string[] = []): this {
        const cls = this.cls;
        const skip = new Set([cls.primaryKey, cls.CREATED_AT, cls.UPDATED_AT, ...(cls.uniqueIds?.columns ?? []), ...except].filter(Boolean) as string[]);
        const copy = new cls() as this;
        const attrs: Attributes = {};
        for (const [k, v] of Object.entries(this.attributes)) if (!skip.has(k)) attrs[k] = v;
        copy.setRawAttributes(attrs);
        copy.relations = { ...this.relations };
        return copy;
    }

    // ------------------------------------------------------------ relations

    getRelation<T = unknown>(name: string): T {
        return this.relations[name] as T;
    }

    setRelation(name: string, value: unknown): this {
        this.relations[name] = value;
        return this;
    }

    unsetRelation(name: string): this {
        delete this.relations[name];
        return this;
    }

    relationLoaded(name: string): boolean {
        return name in this.relations;
    }

    /** Eager load onto this model: load('workspace', 'machines.services') or load({ machines: q => ... }). */
    async load(...relations: (string | Record<string, QueryCallback | null>)[]): Promise<this> {
        await Model.eagerLoadRelations([this], parseEager(relations));
        return this;
    }

    async loadMissing(...relations: string[]): Promise<this> {
        const missing = relations.filter((r) => !this.relationLoaded(r.split('.')[0]));
        if (missing.length) await this.load(...missing);
        return this;
    }

    /** Load (once) and return a relation's results: `await machine.related<Workspace>('workspace')`. */
    async related<T = unknown>(name: string): Promise<T> {
        if (!this.relationLoaded(name)) await this.load(name);
        return this.relations[name] as T;
    }

    protected guessForeignKey(): string {
        return `${snake(this.constructor.name)}_id`;
    }

    belongsTo<R extends Model>(related: ModelClass<R>, foreignKey?: string, ownerKey?: string): BelongsTo<R> {
        const fk = foreignKey ?? `${snake(related.name)}_${related.primaryKey}`;
        return new BelongsTo<R>(related as never, this, fk, ownerKey ?? related.primaryKey);
    }

    hasMany<R extends Model>(related: ModelClass<R>, foreignKey?: string, localKey?: string): HasMany<R> {
        return new HasMany<R>(related as never, this, foreignKey ?? this.guessForeignKey(), localKey ?? this.getKeyName());
    }

    hasOne<R extends Model>(related: ModelClass<R>, foreignKey?: string, localKey?: string): HasOne<R> {
        return new HasOne<R>(related as never, this, foreignKey ?? this.guessForeignKey(), localKey ?? this.getKeyName());
    }

    belongsToMany<R extends Model>(related: ModelClass<R>, table?: string, foreignPivotKey?: string, relatedPivotKey?: string, parentKey?: string, relatedKey?: string): BelongsToMany<R> {
        const pivot = table ?? [snake(this.constructor.name), snake(related.name)].sort().join('_');
        return new BelongsToMany<R>(
            related as never,
            this,
            pivot,
            foreignPivotKey ?? this.guessForeignKey(),
            relatedPivotKey ?? `${snake(related.name)}_id`,
            parentKey ?? this.getKeyName(),
            relatedKey ?? related.primaryKey,
        );
    }

    morphMany<R extends Model>(related: ModelClass<R>, name: string, type?: string, id?: string, localKey?: string): MorphMany<R> {
        return new MorphMany<R>(related as never, this, type ?? `${name}_type`, id ?? `${name}_id`, localKey ?? this.getKeyName());
    }

    morphOne<R extends Model>(related: ModelClass<R>, name: string, type?: string, id?: string, localKey?: string): MorphOne<R> {
        return new MorphOne<R>(related as never, this, type ?? `${name}_type`, id ?? `${name}_id`, localKey ?? this.getKeyName());
    }

    morphTo<R extends Model = Model>(name: string, type?: string, id?: string, ownerKey?: string): MorphTo<R> {
        return new MorphTo<R>(this, type ?? `${name}_type`, id ?? `${name}_id`, ownerKey ?? null, (t) => resolveMorph(t) as never);
    }

    morphToMany<R extends Model>(related: ModelClass<R>, name: string, table?: string, foreignPivotKey?: string, relatedPivotKey?: string, parentKey?: string, relatedKey?: string): MorphToMany<R> {
        return new MorphToMany<R>(
            related as never,
            this,
            name,
            table ?? `${name}s`,
            foreignPivotKey ?? `${name}_id`,
            relatedPivotKey ?? `${snake(related.name)}_id`,
            parentKey ?? this.getKeyName(),
            relatedKey ?? related.primaryKey,
        );
    }

    morphedByMany<R extends Model>(related: ModelClass<R>, name: string, table?: string, foreignPivotKey?: string, relatedPivotKey?: string, parentKey?: string, relatedKey?: string): MorphToMany<R> {
        return new MorphToMany<R>(
            related as never,
            this,
            name,
            table ?? `${name}s`,
            foreignPivotKey ?? this.guessForeignKey(),
            relatedPivotKey ?? `${name}_id`,
            parentKey ?? this.getKeyName(),
            relatedKey ?? related.primaryKey,
            true,
        );
    }

    // ------------------------------------------------------------ serialisation

    makeHidden(...keys: (string | string[])[]): this {
        this.instanceHidden = [...(this.instanceHidden ?? this.cls.hidden), ...keys.flat()];
        if (this.instanceVisible) this.instanceVisible = this.instanceVisible.filter((k) => !keys.flat().includes(k));
        return this;
    }

    makeVisible(...keys: (string | string[])[]): this {
        const list = keys.flat();
        this.instanceHidden = (this.instanceHidden ?? [...this.cls.hidden]).filter((k) => !list.includes(k));
        if (this.instanceVisible || this.cls.visible.length) this.instanceVisible = [...(this.instanceVisible ?? this.cls.visible), ...list];
        return this;
    }

    setHidden(keys: string[]): this {
        this.instanceHidden = keys;
        return this;
    }

    setVisible(keys: string[]): this {
        this.instanceVisible = keys;
        return this;
    }

    append(...keys: (string | string[])[]): this {
        this.instanceAppends = [...(this.instanceAppends ?? this.cls.appends), ...keys.flat()];
        return this;
    }

    setAppends(keys: string[]): this {
        this.instanceAppends = keys;
        return this;
    }

    getHidden(): string[] {
        return [...(this.instanceHidden ?? this.cls.hidden)];
    }

    getVisible(): string[] {
        return [...(this.instanceVisible ?? this.cls.visible)];
    }

    protected isSerializable(key: string): boolean {
        const visible = this.getVisible();
        if (visible.length && !visible.includes(key)) return false;
        return !this.getHidden().includes(key);
    }

    attributesToArray(): Attributes {
        const out: Attributes = {};
        const casts = this.getCasts();
        for (const key of Object.keys(this.attributes)) {
            if (!this.isSerializable(key)) continue;
            const cast = casts[key];
            const value = this.getAttribute(key);
            out[key] = castSerialize(cast, value);
        }
        for (const key of this.instanceAppends ?? this.cls.appends) {
            if (!this.isSerializable(key)) continue;
            out[key] = castSerialize(undefined, this.getAttribute(key));
        }
        return out;
    }

    relationsToArray(): Attributes {
        const out: Attributes = {};
        for (const [name, value] of Object.entries(this.relations)) {
            const key = relationKey(name);
            if (!this.isSerializable(key) || !this.isSerializable(name)) continue;
            out[key] = serializeValue(value);
        }
        return out;
    }

    toArray(): Attributes {
        return { ...this.attributesToArray(), ...this.relationsToArray() };
    }

    toJSON(): Attributes {
        return this.toArray();
    }

    /** Only these keys of toArray() (Laravel `$model->only([...])`). */
    only(...keys: (string | string[])[]): Attributes {
        const out: Attributes = {};
        for (const k of keys.flat()) out[k] = this.getAttribute(k) ?? null;
        return out;
    }
}

function serializeValue(value: unknown): unknown {
    if (value instanceof Model) return value.toArray();
    if (Array.isArray(value)) return value.map(serializeValue);
    if (value && typeof value === 'object' && 'toJSON' in value && typeof (value as { toJSON: unknown }).toJSON === 'function') return (value as { toJSON(): unknown }).toJSON();
    return value;
}

/** INSERT returning the new auto-increment id on every driver. */
export async function insertGetId(table: string, values: Attributes, pk = 'id'): Promise<number> {
    if (driver() === 'mysql' || driver() === 'mariadb') {
        const r = await db().insertInto(table).values(values as never).executeTakeFirstOrThrow();
        return Number(r.insertId);
    }
    if (Object.keys(values).length === 0) {
        const r = (await db()
            .insertInto(table)
            .defaultValues()
            .returning(pk as never)
            .executeTakeFirstOrThrow()) as Record<string, unknown>;
        return Number(r[pk]);
    }
    const r = (await db()
        .insertInto(table)
        .values(values as never)
        .returning(pk as never)
        .executeTakeFirstOrThrow()) as Record<string, unknown>;
    return Number(r[pk]);
}

/** Time-ordered UUID v7 (Laravel 12's HasUuids default). */
export function uuid7(): string {
    const ms = BigInt(Date.now());
    const bytes = crypto.randomBytes(16);
    bytes[0] = Number((ms >> 40n) & 0xffn);
    bytes[1] = Number((ms >> 32n) & 0xffn);
    bytes[2] = Number((ms >> 24n) & 0xffn);
    bytes[3] = Number((ms >> 16n) & 0xffn);
    bytes[4] = Number((ms >> 8n) & 0xffn);
    bytes[5] = Number(ms & 0xffn);
    bytes[6] = (bytes[6] & 0x0f) | 0x70;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const h = bytes.toString('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** ULID: 26 chars, Crockford base32 (Str::ulid()). */
export function ulid(): string {
    let ms = Date.now();
    let time = '';
    for (let i = 0; i < 10; i++) {
        time = CROCKFORD[ms % 32] + time;
        ms = Math.floor(ms / 32);
    }
    const rand = crypto.randomBytes(16);
    let random = '';
    for (let i = 0; i < 16; i++) random += CROCKFORD[rand[i] % 32];
    return time + random;
}

export { Builder, ModelNotFoundException };
