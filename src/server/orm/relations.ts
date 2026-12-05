/**
 * Eloquent relations. A relation is a constrained Builder over the related model
 * and is awaitable: `await workspace.machines()` gives the results (like
 * `$workspace->machines`), `workspace.machines().where(...).get()` queries further.
 * Results are cached on the parent (`getRelation`) when loaded via `load()`/`with()`.
 */
import { sql, type SqlBool } from 'kysely';
import { rawDb as db } from './db';
import { now } from '@/server/laravel/clock';
import { Builder, type AnySelect, type Clause, type EagerTree, type ModelStatic, type QueryCallback } from './Builder';
import type { Model } from './Model';

type AnyModel = Model;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Related<R extends Model> = ModelStatic<R> & { [k: string]: any };

const uniq = (values: unknown[]) => [...new Set(values.filter((v) => v !== null && v !== undefined))];
const keyOf = (v: unknown) => String(v);

/** An eager tree back as `with()` paths ({ 'a': fn, 'a.b': fn }), keeping every level and constraint. */
function eagerPaths(tree: EagerTree, prefix = '', into: Record<string, QueryCallback | null> = {}): Record<string, QueryCallback | null> {
    for (const [name, node] of Object.entries(tree)) {
        const path = prefix + name;
        into[path] = node.constraint;
        eagerPaths(node.nested, `${path}.`, into);
    }
    return into;
}

export abstract class Relation<R extends Model, TResult> extends Builder<R> implements PromiseLike<TResult> {
    protected eagerModels: AnyModel[] | null = null;

    constructor(
        readonly related: Related<R>,
        readonly parent: AnyModel,
    ) {
        super(related);
    }

    /** `$parent->relation`: the results. */
    abstract getResults(): Promise<TResult>;
    /** Result for a parent with no matches (null or []). */
    protected abstract emptyResult(): TResult;
    /** Constraints for one parent (lazy) or all eager parents. */
    protected abstract relationClauses(): Clause[];
    /** Distribute eager results onto parents. */
    protected abstract match(models: AnyModel[], results: R[], name: string): void;
    /** Correlated subquery (FROM related WHERE related.fk = parentTable.key ...) for whereHas/withCount. */
    abstract existenceQuery(parentTable: string): AnySelect;

    protected override constraintClauses(): Clause[] {
        return this.relationClauses();
    }

    // Thenable: `await model.relation()`.
    then<A = TResult, B = never>(onfulfilled?: ((value: TResult) => A | PromiseLike<A>) | null, onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null): Promise<A | B> {
        return this.getResults().then(onfulfilled, onrejected);
    }

    async eagerLoadAndMatch(models: AnyModel[], name: string, constraint: QueryCallback | null, nested: EagerTree): Promise<void> {
        this.eagerModels = models;
        if (constraint) constraint(this as unknown as Builder<Model>);
        if (Object.keys(nested).length) Object.assign(this.eager, nested);
        const results = await this.get();
        for (const m of models) m.setRelation(name, this.emptyResult());
        this.match(models, results, name);
    }
}

// ------------------------------------------------------------------ BelongsTo

export class BelongsTo<R extends Model> extends Relation<R, R | null> {
    constructor(
        related: Related<R>,
        parent: AnyModel,
        readonly foreignKey: string,
        readonly ownerKey: string,
    ) {
        super(related, parent);
    }

    protected relationClauses(): Clause[] {
        const col = `${this.table}.${this.ownerKey}`;
        if (this.eagerModels) {
            const keys = uniq(this.eagerModels.map((m) => m.getAttribute(this.foreignKey)));
            return [{ boolean: 'and', build: keys.length ? (eb) => eb(sql.ref(col), 'in', keys) : () => sql<SqlBool>`0 = 1` }];
        }
        const value = this.parent.getAttribute(this.foreignKey);
        return [{ boolean: 'and', build: value === null || value === undefined ? () => sql<SqlBool>`0 = 1` : (eb) => eb(sql.ref(col), '=', value) }];
    }

    protected emptyResult(): R | null {
        return null;
    }

    async getResults(): Promise<R | null> {
        if (this.parent.getAttribute(this.foreignKey) === null || this.parent.getAttribute(this.foreignKey) === undefined) return null;
        return this.first();
    }

    protected match(models: AnyModel[], results: R[], name: string): void {
        const dict = new Map(results.map((r) => [keyOf(r.getAttribute(this.ownerKey)), r]));
        for (const m of models) m.setRelation(name, dict.get(keyOf(m.getAttribute(this.foreignKey))) ?? null);
    }

    existenceQuery(parentTable: string): AnySelect {
        const alias = parentTable === this.table ? `${this.table}_self` : this.table;
        const q = this.clone();
        q.eagerModels = [];
        return db()
            .selectFrom(alias === this.table ? this.table : `${this.table} as ${alias}`)
            .where((eb) => eb.and([eb(sql.ref(`${alias}.${this.ownerKey}`), '=', sql.ref(`${parentTable}.${this.foreignKey}`)), ...userWheres(q, eb)]));
    }

    /** Set the foreign key from a model (or id) and cache the relation. */
    associate(model: R | number | string | null): AnyModel {
        const id = model && typeof model === 'object' ? model.getAttribute(this.ownerKey) : model;
        this.parent.setAttribute(this.foreignKey, id);
        if (model && typeof model === 'object') this.parent.setRelation(this.relationName(), model);
        return this.parent;
    }

    dissociate(): AnyModel {
        this.parent.setAttribute(this.foreignKey, null);
        return this.parent;
    }

    private relationName(): string {
        return this.foreignKey.replace(/_id$/, '').replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
    }
}

/** Wheres the caller added on a relation, without its parent constraint (for subqueries). */
function userWheres(q: Builder<Model>, eb: Parameters<Builder<Model>['compileWheres']>[0]) {
    const w = q.compileWheres(eb, false);
    return w ? [w] : [];
}

// ------------------------------------------------------------------ HasOne / HasMany

abstract class HasOneOrMany<R extends Model, TResult> extends Relation<R, TResult> {
    constructor(
        related: Related<R>,
        parent: AnyModel,
        readonly foreignKey: string,
        readonly localKey: string,
    ) {
        super(related, parent);
    }

    protected morphClauses(_table: string = this.table): Clause[] {
        return [];
    }

    protected relationClauses(): Clause[] {
        const col = `${this.table}.${this.foreignKey}`;
        if (this.eagerModels) {
            const keys = uniq(this.eagerModels.map((m) => m.getAttribute(this.localKey)));
            return [{ boolean: 'and', build: keys.length ? (eb) => eb(sql.ref(col), 'in', keys) : () => sql<SqlBool>`0 = 1` }, ...this.morphClauses()];
        }
        const value = this.parent.getAttribute(this.localKey);
        return [{ boolean: 'and', build: value === null || value === undefined ? () => sql<SqlBool>`0 = 1` : (eb) => eb(sql.ref(col), '=', value) }, ...this.morphClauses()];
    }

    protected override creationAttributes(): Record<string, unknown> {
        return { [this.foreignKey]: this.parent.getAttribute(this.localKey) };
    }

    existenceQuery(parentTable: string): AnySelect {
        const alias = parentTable === this.table ? `${this.table}_self` : this.table;
        const q = this.clone();
        return db()
            .selectFrom(alias === this.table ? this.table : `${this.table} as ${alias}`)
            .where((eb) => {
                const morph = this.morphClauses(alias).map((c) => c.build(eb));
                return eb.and([eb(sql.ref(`${alias}.${this.foreignKey}`), '=', sql.ref(`${parentTable}.${this.localKey}`)), ...morph, ...userWheres(q, eb)]);
            });
    }

    /** Save a model under this parent (sets the foreign key). */
    async save(model: R): Promise<R> {
        model.forceFill(this.creationAttributes());
        await model.save();
        return model;
    }

    async saveMany(models: R[]): Promise<R[]> {
        for (const m of models) await this.save(m);
        return models;
    }

    async createMany(records: Record<string, unknown>[]): Promise<R[]> {
        const out: R[] = [];
        for (const r of records) out.push(await this.create(r));
        return out;
    }
}

export class HasMany<R extends Model> extends HasOneOrMany<R, R[]> {
    protected emptyResult(): R[] {
        return [];
    }
    async getResults(): Promise<R[]> {
        const v = this.parent.getAttribute(this.localKey);
        return v === null || v === undefined ? [] : this.get();
    }
    protected match(models: AnyModel[], results: R[], name: string): void {
        const dict = new Map<string, R[]>();
        for (const r of results) {
            const k = keyOf(r.getAttribute(this.foreignKey));
            if (!dict.has(k)) dict.set(k, []);
            dict.get(k)!.push(r);
        }
        for (const m of models) m.setRelation(name, dict.get(keyOf(m.getAttribute(this.localKey))) ?? []);
    }
}

export class HasOne<R extends Model> extends HasOneOrMany<R, R | null> {
    protected emptyResult(): R | null {
        return null;
    }
    async getResults(): Promise<R | null> {
        const v = this.parent.getAttribute(this.localKey);
        return v === null || v === undefined ? null : this.first();
    }
    protected match(models: AnyModel[], results: R[], name: string): void {
        const dict = new Map<string, R>();
        for (const r of results) {
            const k = keyOf(r.getAttribute(this.foreignKey));
            if (!dict.has(k)) dict.set(k, r);
        }
        for (const m of models) m.setRelation(name, dict.get(keyOf(m.getAttribute(this.localKey))) ?? null);
    }
}

export class MorphMany<R extends Model> extends HasMany<R> {
    constructor(
        related: Related<R>,
        parent: AnyModel,
        readonly morphType: string,
        foreignKey: string,
        localKey: string,
    ) {
        super(related, parent, foreignKey, localKey);
    }
    protected override morphClauses(table: string = this.table): Clause[] {
        const type = this.parent.getMorphClass();
        return [{ boolean: 'and', build: (eb) => eb(sql.ref(`${table}.${this.morphType}`), '=', type) }];
    }
    protected override creationAttributes(): Record<string, unknown> {
        return { ...super.creationAttributes(), [this.morphType]: this.parent.getMorphClass() };
    }
}

export class MorphOne<R extends Model> extends HasOne<R> {
    constructor(
        related: Related<R>,
        parent: AnyModel,
        readonly morphType: string,
        foreignKey: string,
        localKey: string,
    ) {
        super(related, parent, foreignKey, localKey);
    }
    protected override morphClauses(table: string = this.table): Clause[] {
        const type = this.parent.getMorphClass();
        return [{ boolean: 'and', build: (eb) => eb(sql.ref(`${table}.${this.morphType}`), '=', type) }];
    }
    protected override creationAttributes(): Record<string, unknown> {
        return { ...super.creationAttributes(), [this.morphType]: this.parent.getMorphClass() };
    }
}

// ------------------------------------------------------------------ BelongsToMany

export type PivotIds = unknown | unknown[] | Record<string, Record<string, unknown>>;

export class BelongsToMany<R extends Model> extends Relation<R, R[]> {
    protected pivotColumns: string[] = [];
    protected pivotTimestamps = false;
    protected pivotWheres: Clause[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    protected pivotClass: (new () => any) | null = null;
    protected accessor = 'pivot';

    constructor(
        related: Related<R>,
        parent: AnyModel,
        readonly pivotTable: string,
        readonly foreignPivotKey: string,
        readonly relatedPivotKey: string,
        readonly parentKey: string,
        readonly relatedKey: string,
    ) {
        super(related, parent);
    }

    withPivot(...columns: string[]): this {
        this.pivotColumns.push(...columns.flat());
        return this;
    }
    withTimestamps(): this {
        this.pivotTimestamps = true;
        return this;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    using(pivotClass: new () => any): this {
        this.pivotClass = pivotClass;
        return this;
    }
    as(accessor: string): this {
        this.accessor = accessor;
        return this;
    }
    wherePivot(column: string, operatorOrValue: unknown, value?: unknown): this {
        const [op, v] = value === undefined ? ['=', operatorOrValue] : [String(operatorOrValue), value];
        const col = `${this.pivotTable}.${column}`;
        this.pivotWheres.push({ boolean: 'and', build: (eb) => (v === null ? eb(sql.ref(col), op === '=' ? 'is' : 'is not', null) : eb(sql.ref(col), op as '=', v)) });
        return this;
    }
    wherePivotIn(column: string, values: unknown[]): this {
        const col = `${this.pivotTable}.${column}`;
        this.pivotWheres.push({ boolean: 'and', build: values.length ? (eb) => eb(sql.ref(col), 'in', values) : () => sql<SqlBool>`0 = 1` });
        return this;
    }

    protected morphPivotClauses(): Clause[] {
        return [];
    }

    protected allPivotColumns(): string[] {
        const cols = [this.foreignPivotKey, this.relatedPivotKey, ...this.pivotColumns, ...this.morphPivotColumns()];
        if (this.pivotTimestamps) cols.push('created_at', 'updated_at');
        return [...new Set(cols)];
    }

    protected morphPivotColumns(): string[] {
        return [];
    }

    protected override baseSelect(): AnySelect {
        return db().selectFrom(this.table).innerJoin(this.pivotTable, `${this.pivotTable}.${this.relatedPivotKey}`, `${this.table}.${this.relatedKey}`);
    }

    protected override baseColumns() {
        return this.allPivotColumns().map((c) => sql.ref(`${this.pivotTable}.${c}`).as(`pivot_${c}`) as never);
    }

    protected relationClauses(): Clause[] {
        const col = `${this.pivotTable}.${this.foreignPivotKey}`;
        const base: Clause =
            this.eagerModels !== null
                ? (() => {
                      const keys = uniq(this.eagerModels.map((m) => m.getAttribute(this.parentKey)));
                      return { boolean: 'and' as const, build: keys.length ? (eb) => eb(sql.ref(col), 'in', keys) : () => sql<SqlBool>`0 = 1` };
                  })()
                : { boolean: 'and', build: (eb) => eb(sql.ref(col), '=', this.parent.getAttribute(this.parentKey) ?? null) };
        return [base, ...this.morphPivotClauses(), ...this.pivotWheres];
    }

    protected override hydrate(rows: Record<string, unknown>[]): R[] {
        return rows.map((row) => {
            const attrs: Record<string, unknown> = {};
            const pivot: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(row)) {
                if (k.startsWith('pivot_')) pivot[k.slice(6)] = v;
                else attrs[k] = v;
            }
            const [model] = this.related.hydrate([attrs]);
            let pivotValue: unknown = pivot;
            if (this.pivotClass) {
                const p = new this.pivotClass();
                p.setRawAttributes(pivot, true);
                p.exists = true;
                pivotValue = p;
            }
            model.setRelation(this.accessor, pivotValue);
            return model;
        });
    }

    protected emptyResult(): R[] {
        return [];
    }

    async getResults(): Promise<R[]> {
        const v = this.parent.getAttribute(this.parentKey);
        return v === null || v === undefined ? [] : this.get();
    }

    protected match(models: AnyModel[], results: R[], name: string): void {
        const dict = new Map<string, R[]>();
        for (const r of results) {
            const pivot = r.getRelation(this.accessor) as Record<string, unknown> | { getAttribute(k: string): unknown };
            const fk = typeof (pivot as { getAttribute?: unknown }).getAttribute === 'function' ? (pivot as { getAttribute(k: string): unknown }).getAttribute(this.foreignPivotKey) : (pivot as Record<string, unknown>)[this.foreignPivotKey];
            const k = keyOf(fk);
            if (!dict.has(k)) dict.set(k, []);
            dict.get(k)!.push(r);
        }
        for (const m of models) m.setRelation(name, dict.get(keyOf(m.getAttribute(this.parentKey))) ?? []);
    }

    existenceQuery(parentTable: string): AnySelect {
        const q = this.clone();
        return db()
            .selectFrom(this.table)
            .innerJoin(this.pivotTable, `${this.pivotTable}.${this.relatedPivotKey}`, `${this.table}.${this.relatedKey}`)
            .where((eb) => {
                const extra = [...this.morphPivotClauses(), ...this.pivotWheres].map((c) => c.build(eb));
                return eb.and([eb(sql.ref(`${this.pivotTable}.${this.foreignPivotKey}`), '=', sql.ref(`${parentTable}.${this.parentKey}`)), ...extra, ...userWheres(q, eb)]);
            });
    }

    // ----- pivot writes

    protected parentId(): unknown {
        return this.parent.getAttribute(this.parentKey);
    }

    protected pivotBase(): Record<string, unknown> {
        return { [this.foreignPivotKey]: this.parentId() };
    }

    protected normaliseIds(ids: PivotIds): Map<string, { id: unknown; attrs: Record<string, unknown> }> {
        const out = new Map<string, { id: unknown; attrs: Record<string, unknown> }>();
        const add = (id: unknown, attrs: Record<string, unknown> = {}) => {
            const raw = id && typeof id === 'object' && 'getAttribute' in (id as object) ? (id as AnyModel).getAttribute(this.relatedKey) : id;
            out.set(keyOf(raw), { id: raw, attrs });
        };
        if (Array.isArray(ids)) ids.forEach((id) => add(id));
        else if (ids && typeof ids === 'object' && !('getAttribute' in (ids as object))) {
            for (const [id, attrs] of Object.entries(ids as Record<string, Record<string, unknown>>)) add(/^\d+$/.test(id) ? Number(id) : id, attrs);
        } else add(ids);
        return out;
    }

    async attach(ids: PivotIds, attributes: Record<string, unknown> = {}): Promise<void> {
        const stamp = now();
        const rows = [...this.normaliseIds(ids).values()].map(({ id, attrs }) => ({
            ...this.pivotBase(),
            [this.relatedPivotKey]: id,
            ...(this.pivotTimestamps ? { created_at: stamp, updated_at: stamp } : {}),
            ...attributes,
            ...attrs,
        }));
        if (rows.length) await db().insertInto(this.pivotTable).values(rows as never).execute();
    }

    async detach(ids?: PivotIds): Promise<number> {
        let q = db()
            .deleteFrom(this.pivotTable)
            .where((eb) => eb.and(Object.entries(this.pivotBase()).map(([k, v]) => eb(sql.ref(k), '=', v))));
        if (ids !== undefined) {
            const list = [...this.normaliseIds(ids).values()].map((x) => x.id);
            if (list.length === 0) return 0;
            q = q.where(sql.ref(this.relatedPivotKey), 'in', list);
        }
        const r = await q.executeTakeFirst();
        return Number(r.numDeletedRows ?? 0);
    }

    protected async currentIds(): Promise<unknown[]> {
        const rows = (await db()
            .selectFrom(this.pivotTable)
            .select(sql.ref(this.relatedPivotKey).as('id'))
            .where((eb) => eb.and(Object.entries(this.pivotBase()).map(([k, v]) => eb(sql.ref(k), '=', v))))
            .execute()) as { id: unknown }[];
        return rows.map((r) => r.id);
    }

    async updateExistingPivot(id: unknown, attributes: Record<string, unknown>): Promise<number> {
        const set = { ...attributes, ...(this.pivotTimestamps ? { updated_at: now() } : {}) };
        const r = await db()
            .updateTable(this.pivotTable)
            .set(set as never)
            .where((eb) => eb.and([...Object.entries(this.pivotBase()).map(([k, v]) => eb(sql.ref(k), '=', v)), eb(sql.ref(this.relatedPivotKey), '=', id)]))
            .executeTakeFirst();
        return Number(r.numUpdatedRows ?? 0);
    }

    async sync(ids: PivotIds, detaching = true): Promise<{ attached: unknown[]; detached: unknown[]; updated: unknown[] }> {
        const wanted = this.normaliseIds(ids);
        const current = (await this.currentIds()).map((id) => keyOf(id));
        const changes = { attached: [] as unknown[], detached: [] as unknown[], updated: [] as unknown[] };
        if (detaching) {
            const detach = current.filter((id) => !wanted.has(id));
            if (detach.length) {
                await this.detach(detach.map((id) => (/^\d+$/.test(id) ? Number(id) : id)));
                changes.detached = detach.map((id) => (/^\d+$/.test(id) ? Number(id) : id));
            }
        }
        for (const [k, { id, attrs }] of wanted) {
            if (!current.includes(k)) {
                await this.attach(id, attrs);
                changes.attached.push(id);
            } else if (Object.keys(attrs).length && (await this.updateExistingPivot(id, attrs)) > 0) {
                changes.updated.push(id);
            }
        }
        return changes;
    }

    async syncWithoutDetaching(ids: PivotIds) {
        return this.sync(ids, false);
    }

    async toggle(ids: PivotIds): Promise<{ attached: unknown[]; detached: unknown[] }> {
        const current = (await this.currentIds()).map(keyOf);
        const out = { attached: [] as unknown[], detached: [] as unknown[] };
        for (const [k, { id, attrs }] of this.normaliseIds(ids)) {
            if (current.includes(k)) {
                await this.detach(id);
                out.detached.push(id);
            } else {
                await this.attach(id, attrs);
                out.attached.push(id);
            }
        }
        return out;
    }
}

export class MorphToMany<R extends Model> extends BelongsToMany<R> {
    constructor(
        related: Related<R>,
        parent: AnyModel,
        readonly morphName: string,
        pivotTable: string,
        foreignPivotKey: string,
        relatedPivotKey: string,
        parentKey: string,
        relatedKey: string,
        /** morphedByMany: the type column holds the related model's morph class. */
        readonly inverse = false,
    ) {
        super(related, parent, pivotTable, foreignPivotKey, relatedPivotKey, parentKey, relatedKey);
    }

    protected morphClass(): string {
        return this.inverse ? (new this.related() as Model).getMorphClass() : this.parent.getMorphClass();
    }

    protected override morphPivotClauses(): Clause[] {
        const type = this.morphClass();
        return [{ boolean: 'and', build: (eb) => eb(sql.ref(`${this.pivotTable}.${this.morphName}_type`), '=', type) }];
    }

    protected override morphPivotColumns(): string[] {
        return [`${this.morphName}_type`];
    }

    protected override pivotBase(): Record<string, unknown> {
        return { ...super.pivotBase(), [`${this.morphName}_type`]: this.morphClass() };
    }
}

// ------------------------------------------------------------------ MorphTo

/** Resolves a morph type string ('machine' or 'App\\Models\\Machine') to a model class. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type MorphResolver = (type: string) => Related<any> | undefined;

export class MorphTo<R extends Model = Model> implements PromiseLike<R | null> {
    constructor(
        readonly parent: AnyModel,
        readonly morphType: string,
        readonly foreignKey: string,
        readonly ownerKey: string | null,
        private readonly resolve: MorphResolver,
    ) {}

    async getResults(): Promise<R | null> {
        const type = this.parent.getAttribute(this.morphType);
        const id = this.parent.getAttribute(this.foreignKey);
        if (!type || id === null || id === undefined) return null;
        const cls = this.resolve(String(type));
        if (!cls) throw new Error(`Class "${String(type)}" not found`);
        const key = this.ownerKey ?? cls.primaryKey;
        return (await cls.query().where(`${cls.table}.${key}`, id).first()) as R | null;
    }

    then<A = R | null, B = never>(onfulfilled?: ((value: R | null) => A | PromiseLike<A>) | null, onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null): Promise<A | B> {
        return this.getResults().then(onfulfilled, onrejected);
    }

    associate(model: Model): AnyModel {
        this.parent.setAttribute(this.foreignKey, model.getKey());
        this.parent.setAttribute(this.morphType, model.getMorphClass());
        return this.parent;
    }

    async eagerLoadAndMatch(models: AnyModel[], name: string, constraint: QueryCallback | null, nested: EagerTree): Promise<void> {
        const byType = new Map<string, AnyModel[]>();
        for (const m of models) {
            m.setRelation(name, null);
            const type = m.getAttribute(this.morphType);
            if (!type) continue;
            if (!byType.has(String(type))) byType.set(String(type), []);
            byType.get(String(type))!.push(m);
        }
        for (const [type, group] of byType) {
            const cls = this.resolve(type);
            if (!cls) continue;
            const key = this.ownerKey ?? cls.primaryKey;
            const q = cls.query().whereIn(`${cls.table}.${key}`, uniq(group.map((m) => m.getAttribute(this.foreignKey))));
            if (constraint) constraint(q);
            if (Object.keys(nested).length) q.with(eagerPaths(nested));
            const results = (await q.get()) as Model[];
            const dict = new Map(results.map((r) => [keyOf(r.getAttribute(key)), r]));
            for (const m of group) m.setRelation(name, dict.get(keyOf(m.getAttribute(this.foreignKey))) ?? null);
        }
    }

    existenceQuery(): AnySelect {
        throw new Error('whereHas on a morphTo relation is not supported; use whereHasMorph-style explicit queries.');
    }

    whereHas(): unknown {
        throw new Error('whereHas on a morphTo relation is not supported.');
    }
}
