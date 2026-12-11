/**
 * The Eloquent query builder over Kysely: `Model.query().where(...).orderBy(...).get()`.
 *
 * Wheres are kept as clauses and compiled at execution time, so the same builder
 * can select, count, update or delete. Anything this API lacks goes through
 * `modifyQuery(qb => qb.innerJoin(...))` (raw Kysely) or `whereRaw(sql`...`)`.
 */
import { sql, type Expression, type ExpressionBuilder, type RawBuilder, type SelectQueryBuilder, type SqlBool } from 'kysely';
import { driver as defaultDriver } from '@/server/db';
import { connectionDriver } from '@/server/db/connections';
import { rawDb } from './db';
import { now } from '@/server/laravel/clock';
import { fromDateTime } from './casts';
import type { Model } from './Model';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyEB = ExpressionBuilder<any, any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnySelect = SelectQueryBuilder<any, any, any>;
export type WhereExpr = (eb: AnyEB) => Expression<SqlBool>;
export interface Clause {
    boolean: 'and' | 'or';
    build: WhereExpr;
}
export type Operator = '=' | '!=' | '<>' | '<' | '>' | '<=' | '>=' | 'like' | 'not like' | 'ilike' | 'not ilike' | 'in' | 'not in' | 'is' | 'is not';

/** Constraint callback for eager loads and whereHas. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type QueryCallback = (query: Builder<any>) => unknown;
export interface EagerTree {
    [relation: string]: { constraint: QueryCallback | null; nested: EagerTree };
}

/** What Builder needs from a model class (structural, to avoid an import cycle). */
export interface ModelStatic<M extends Model> {
    new (attributes?: Record<string, unknown>): M;
    readonly name: string;
    table: string;
    primaryKey: string;
    timestamps: boolean;
    UPDATED_AT: string | null;
    CREATED_AT: string | null;
    defaultWith: readonly string[];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    scopes: Record<string, (query: any, ...args: any[]) => unknown>;
    globalScopes(): Record<string, QueryCallback>;
    hydrate(rows: Record<string, unknown>[]): M[];
    eagerLoadRelations(models: Model[], tree: EagerTree): Promise<void>;
}

export class ModelNotFoundException extends Error {
    constructor(
        readonly model: string,
        readonly ids: unknown[] = [],
    ) {
        super(`No query results for model [${model}]${ids.length ? ' ' + ids.join(', ') : '.'}`);
    }
}

export class MultipleRecordsFoundException extends Error {}

const ref = (column: string) => sql.ref(column);

export function parseEager(relations: (string | Record<string, QueryCallback | null>)[], into: EagerTree = {}): EagerTree {
    const add = (path: string, constraint: QueryCallback | null) => {
        const [head, ...rest] = path.split('.');
        into[head] ??= { constraint: null, nested: {} };
        if (rest.length === 0) {
            if (constraint) into[head].constraint = constraint;
        } else {
            parseEager([{ [rest.join('.')]: constraint }], into[head].nested);
        }
    };
    for (const r of relations) {
        if (typeof r === 'string') add(r, null);
        else for (const [path, fn] of Object.entries(r)) add(path, fn);
    }
    return into;
}

export class Builder<M extends Model> {
    protected wheres: Clause[] = [];
    protected orders: { column: string | RawBuilder<unknown>; direction: 'asc' | 'desc' }[] = [];
    protected limitValue: number | null = null;
    protected offsetValue: number | null = null;
    protected columns: (string | RawBuilder<unknown>)[] | null = null;
    protected modifiers: ((qb: AnySelect) => AnySelect)[] = [];
    protected eager: EagerTree = {};
    protected distinctValue = false;
    protected groups: string[] = [];
    protected lock: 'update' | 'share' | null = null;
    protected removedScopes = new Set<string>();
    /** A named connection (Laravel's `Model::on($connection)`); null is the default. */
    protected connectionName: string | null = null;

    constructor(
        readonly model: ModelStatic<M>,
        readonly table: string = model.table,
    ) {
        if (model.defaultWith.length) parseEager([...model.defaultWith], this.eager);
    }

    // ------------------------------------------------------------ wheres

    protected pushWhere(boolean: 'and' | 'or', build: WhereExpr): this {
        this.wheres.push({ boolean, build });
        return this;
    }

    protected whereClause(column: unknown, operatorOrValue: unknown, value: unknown, args: number): WhereExpr {
        if (typeof column === 'function') {
            const nested = new Builder(this.model, this.table);
            (column as (q: Builder<M>) => unknown)(nested);
            return (eb) => nested.compileWheres(eb, false) ?? sql<SqlBool>`1 = 1`;
        }
        if (column && typeof column === 'object' && !('isSelectQueryBuilder' in column) && !isRaw(column)) {
            const entries = Object.entries(column as Record<string, unknown>);
            return (eb) => eb.and(entries.map(([c, v]) => (v === null ? eb(ref(c), 'is', null) : eb(ref(c), '=', v))));
        }
        if (isRaw(column)) return () => column as RawBuilder<SqlBool>;
        let op: string = '=';
        let val = operatorOrValue;
        if (args >= 3) {
            op = String(operatorOrValue).toLowerCase();
            val = value;
        }
        const col = String(column);
        if (val === null || val === undefined) {
            if (!['=', '!=', '<>', 'is', 'is not'].includes(op)) throw new Error('Illegal operator and value combination.');
            const isNot = op === '!=' || op === '<>' || op === 'is not';
            return (eb) => eb(ref(col), isNot ? 'is not' : 'is', null);
        }
        if (val instanceof Builder) {
            return (eb) => eb(ref(col), op as Operator, val.toSubquery());
        }
        if (op === '<>') op = '!=';
        return (eb) => eb(ref(col), op as Operator, val);
    }

    /** where('col', value) | where('col', op, value) | where({col: value}) | where(q => ...) | where(sql`raw`) */
    where(column: string | Record<string, unknown> | ((query: Builder<M>) => unknown) | RawBuilder<unknown>, operatorOrValue?: unknown, value?: unknown): this {
        return this.pushWhere('and', this.whereClause(column, operatorOrValue, value, arguments.length));
    }

    orWhere(column: string | Record<string, unknown> | ((query: Builder<M>) => unknown) | RawBuilder<unknown>, operatorOrValue?: unknown, value?: unknown): this {
        return this.pushWhere('or', this.whereClause(column, operatorOrValue, value, arguments.length));
    }

    whereNot(column: string | ((query: Builder<M>) => unknown), operatorOrValue?: unknown, value?: unknown): this {
        const inner = this.whereClause(column, operatorOrValue, value, arguments.length);
        return this.pushWhere('and', (eb) => eb.not(inner(eb)));
    }

    whereKey(id: unknown): this {
        const key = `${this.table}.${this.model.primaryKey}`;
        return Array.isArray(id) ? this.whereIn(key, id) : this.where(key, id);
    }

    whereKeyNot(id: unknown): this {
        const key = `${this.table}.${this.model.primaryKey}`;
        return Array.isArray(id) ? this.whereNotIn(key, id) : this.where(key, '!=', id);
    }

    protected inClause(column: string, values: readonly unknown[] | Builder<Model>, not: boolean): WhereExpr {
        if (values instanceof Builder) return (eb) => eb(ref(column), not ? 'not in' : 'in', values.toSubquery());
        const list = [...values];
        if (list.length === 0) return () => (not ? sql<SqlBool>`1 = 1` : sql<SqlBool>`0 = 1`);
        return (eb) => eb(ref(column), not ? 'not in' : 'in', list);
    }

    whereIn(column: string, values: readonly unknown[] | Builder<Model>): this {
        return this.pushWhere('and', this.inClause(column, values, false));
    }
    orWhereIn(column: string, values: readonly unknown[] | Builder<Model>): this {
        return this.pushWhere('or', this.inClause(column, values, false));
    }
    whereNotIn(column: string, values: readonly unknown[] | Builder<Model>): this {
        return this.pushWhere('and', this.inClause(column, values, true));
    }
    orWhereNotIn(column: string, values: readonly unknown[] | Builder<Model>): this {
        return this.pushWhere('or', this.inClause(column, values, true));
    }
    whereNull(column: string): this {
        return this.pushWhere('and', (eb) => eb(ref(column), 'is', null));
    }
    orWhereNull(column: string): this {
        return this.pushWhere('or', (eb) => eb(ref(column), 'is', null));
    }
    whereNotNull(column: string): this {
        return this.pushWhere('and', (eb) => eb(ref(column), 'is not', null));
    }
    orWhereNotNull(column: string): this {
        return this.pushWhere('or', (eb) => eb(ref(column), 'is not', null));
    }
    whereBetween(column: string, [from, to]: readonly [unknown, unknown]): this {
        return this.pushWhere('and', (eb) => eb.between(ref(column), from, to));
    }
    whereNotBetween(column: string, [from, to]: readonly [unknown, unknown]): this {
        return this.pushWhere('and', (eb) => eb.not(eb.between(ref(column), from, to)));
    }
    whereColumn(first: string, operatorOrSecond: string, second?: string): this {
        const [op, other] = second === undefined ? ['=', operatorOrSecond] : [operatorOrSecond, second];
        return this.pushWhere('and', (eb) => eb(ref(first), op as Operator, ref(other)));
    }
    whereRaw(expression: RawBuilder<unknown>): this {
        return this.pushWhere('and', () => expression as RawBuilder<SqlBool>);
    }
    orWhereRaw(expression: RawBuilder<unknown>): this {
        return this.pushWhere('or', () => expression as RawBuilder<SqlBool>);
    }
    whereLike(column: string, value: string, caseSensitive = false): this {
        // Laravel lowercases both sides for case-insensitive LIKE on pgsql.
        if (!caseSensitive && this.driverName() === 'pgsql') return this.pushWhere('and', (eb) => eb(ref(column), 'ilike', value));
        return this.pushWhere('and', (eb) => eb(ref(column), 'like', value));
    }
    orWhereLike(column: string, value: string, caseSensitive = false): this {
        if (!caseSensitive && this.driverName() === 'pgsql') return this.pushWhere('or', (eb) => eb(ref(column), 'ilike', value));
        return this.pushWhere('or', (eb) => eb(ref(column), 'like', value));
    }
    /** whereDate('col', '2026-12-03') / whereDate('col', '>=', date) on the date part. */
    whereDate(column: string, operatorOrValue: unknown, value?: unknown): this {
        const [op, v] = value === undefined ? ['=', operatorOrValue] : [String(operatorOrValue), value];
        const date = v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
        const d = this.driverName();
        const expr = d === 'sqlite' ? sql`strftime('%Y-%m-%d', ${ref(column)})` : d === 'pgsql' ? sql`${ref(column)}::date` : sql`date(${ref(column)})`;
        return this.pushWhere('and', (eb) => eb(expr, op as Operator, date));
    }
    whereExists(subquery: Builder<Model> | ((eb: AnyEB) => AnySelect)): this {
        return this.pushWhere('and', (eb) => eb.exists(subquery instanceof Builder ? subquery.toKysely(true).select(sql`1`.as('one')) : subquery(eb)));
    }
    whereNotExists(subquery: Builder<Model> | ((eb: AnyEB) => AnySelect)): this {
        return this.pushWhere('and', (eb) => eb.not(eb.exists(subquery instanceof Builder ? subquery.toKysely(true).select(sql`1`.as('one')) : subquery(eb))));
    }

    // -------------------------------------------------------- relations

    protected relationFor(name: string): RelationLike {
        const instance = new this.model() as unknown as Record<string, unknown>;
        const fn = instance[name];
        if (typeof fn !== 'function') throw new Error(`Call to undefined relationship [${name}] on model [${this.model.name}].`);
        return (fn as () => RelationLike).call(instance);
    }

    protected hasClause(relation: string, callback: QueryCallback | undefined, exists: boolean): WhereExpr {
        const [head, ...rest] = relation.split('.');
        return (eb) => {
            const rel = this.relationFor(head);
            if (rest.length) {
                rel.whereHas(rest.join('.'), callback);
            } else if (callback) {
                callback(rel as unknown as Builder<Model>);
            }
            const q = rel.existenceQuery(this.table).select(sql`1`.as('one'));
            return exists ? eb.exists(q) : eb.not(eb.exists(q));
        };
    }

    /** whereHas('machines', q => q.where('online', true)); dotted paths nest. */
    whereHas(relation: string, callback?: QueryCallback): this {
        return this.pushWhere('and', this.hasClause(relation, callback, true));
    }
    orWhereHas(relation: string, callback?: QueryCallback): this {
        return this.pushWhere('or', this.hasClause(relation, callback, true));
    }
    has(relation: string): this {
        return this.whereHas(relation);
    }
    whereDoesntHave(relation: string, callback?: QueryCallback): this {
        return this.pushWhere('and', this.hasClause(relation, callback, false));
    }
    orWhereDoesntHave(relation: string, callback?: QueryCallback): this {
        return this.pushWhere('or', this.hasClause(relation, callback, false));
    }
    doesntHave(relation: string): this {
        return this.whereDoesntHave(relation);
    }
    whereRelation(relation: string, column: string, operatorOrValue: unknown, value?: unknown): this {
        return this.whereHas(relation, (q) => (value === undefined ? q.where(column, operatorOrValue) : q.where(column, operatorOrValue, value)));
    }

    /** Eager load: with('workspace', 'machines.services') or with({ machines: q => q.where(...) }). */
    with(...relations: (string | Record<string, QueryCallback | null>)[]): this {
        parseEager(relations, this.eager);
        return this;
    }
    without(...relations: string[]): this {
        for (const r of relations) delete this.eager[r];
        return this;
    }

    /** Adds `<relation>_count` columns (withCount('machines') or withCount({ 'machines as online_count': q => ... })). */
    withCount(...relations: (string | Record<string, QueryCallback>)[]): this {
        const specs: [string, QueryCallback | undefined][] = [];
        for (const r of relations) {
            if (typeof r === 'string') specs.push([r, undefined]);
            else for (const [k, fn] of Object.entries(r)) specs.push([k, fn]);
        }
        if (!this.columns) this.columns = [`${this.table}.*`];
        for (const [spec, fn] of specs) {
            const [name, alias] = spec.split(/\s+as\s+/i);
            const rel = this.relationFor(name);
            if (fn) fn(rel as unknown as Builder<Model>);
            const sub = rel.existenceQuery(this.table).select(sql`count(*)`.as('aggregate'));
            this.columns.push(sql`(${sub})`.as(alias ?? `${snake(name)}_count`) as unknown as RawBuilder<unknown>);
        }
        return this;
    }

    // -------------------------------------------------------- ordering, limits

    orderBy(column: string | RawBuilder<unknown>, direction: 'asc' | 'desc' | 'ASC' | 'DESC' = 'asc'): this {
        this.orders.push({ column, direction: direction.toLowerCase() as 'asc' | 'desc' });
        return this;
    }
    orderByDesc(column: string): this {
        return this.orderBy(column, 'desc');
    }
    orderByRaw(expression: RawBuilder<unknown>): this {
        this.orders.push({ column: expression, direction: 'asc' });
        return this;
    }
    latest(column?: string): this {
        return this.orderBy(column ?? this.model.CREATED_AT ?? 'created_at', 'desc');
    }
    oldest(column?: string): this {
        return this.orderBy(column ?? this.model.CREATED_AT ?? 'created_at', 'asc');
    }
    inRandomOrder(): this {
        return this.orderByRaw(this.driverName() === 'mysql' || this.driverName() === 'mariadb' ? sql`rand()` : sql`random()`);
    }
    reorder(column?: string, direction: 'asc' | 'desc' = 'asc'): this {
        this.orders = [];
        return column ? this.orderBy(column, direction) : this;
    }
    limit(n: number): this {
        this.limitValue = n;
        return this;
    }
    take(n: number): this {
        return this.limit(n);
    }
    offset(n: number): this {
        this.offsetValue = n;
        return this;
    }
    skip(n: number): this {
        return this.offset(n);
    }
    forPage(page: number, perPage = 15): this {
        return this.offset((page - 1) * perPage).limit(perPage);
    }
    select(...columns: (string | RawBuilder<unknown>)[]): this {
        this.columns = columns.flat();
        return this;
    }
    addSelect(...columns: (string | RawBuilder<unknown>)[]): this {
        this.columns = [...(this.columns ?? [`${this.table}.*`]), ...columns];
        return this;
    }
    distinct(): this {
        this.distinctValue = true;
        return this;
    }
    groupBy(...columns: string[]): this {
        this.groups.push(...columns);
        return this;
    }
    lockForUpdate(): this {
        this.lock = 'update';
        return this;
    }
    sharedLock(): this {
        this.lock = 'share';
        return this;
    }
    join(table: string, first: string, operator: string, second?: string): this {
        const [a, b] = second === undefined ? [first, operator] : [first, second];
        return this.modifyQuery((qb) => qb.innerJoin(table, a, b));
    }
    leftJoin(table: string, first: string, operator: string, second?: string): this {
        const [a, b] = second === undefined ? [first, operator] : [first, second];
        return this.modifyQuery((qb) => qb.leftJoin(table, a, b));
    }

    /** Raw Kysely escape hatch applied when the select is built (joins, having...). */
    modifyQuery(fn: (qb: AnySelect) => AnySelect): this {
        this.modifiers.push(fn);
        return this;
    }

    /** Apply a local scope declared in the model's static `scopes`. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    scope(name: string, ...args: any[]): this {
        const fn = this.model.scopes[name];
        if (!fn) throw new Error(`Call to undefined scope [${name}] on model [${this.model.name}].`);
        fn(this, ...args);
        return this;
    }

    withoutGlobalScope(name: string): this {
        this.removedScopes.add(name);
        return this;
    }
    withoutGlobalScopes(): this {
        for (const name of Object.keys(this.model.globalScopes())) this.removedScopes.add(name);
        return this;
    }

    when<T>(value: T, callback: (query: this, value: T) => unknown, otherwise?: (query: this, value: T) => unknown): this {
        if (value) callback(this, value);
        else if (otherwise) otherwise(this, value);
        return this;
    }
    unless<T>(value: T, callback: (query: this, value: T) => unknown): this {
        if (!value) callback(this, value);
        return this;
    }
    tap(callback: (query: this) => unknown): this {
        callback(this);
        return this;
    }

    /** Run this query on a named connection (Laravel's `Model::on($connection)` / `DB::connection($name)`). */
    onConnection(name: string | null): this {
        this.connectionName = name;
        return this;
    }

    getConnectionName(): string | null {
        return this.connectionName;
    }

    protected conn(): ReturnType<typeof rawDb> {
        return rawDb(this.connectionName);
    }

    protected driverName(): string {
        return this.connectionName ? connectionDriver(this.connectionName) : defaultDriver();
    }

    clone(): this {
        const copy = Object.create(Object.getPrototypeOf(this)) as this;
        Object.assign(copy, this);
        copy.wheres = [...this.wheres];
        copy.orders = [...this.orders];
        copy.columns = this.columns ? [...this.columns] : null;
        copy.modifiers = [...this.modifiers];
        copy.eager = { ...this.eager };
        copy.groups = [...this.groups];
        copy.removedScopes = new Set(this.removedScopes);
        return copy;
    }

    // -------------------------------------------------------- compilation

    /** Extra clauses that always apply (relation constraints). */
    protected constraintClauses(): Clause[] {
        return [];
    }

    private scopeClauses(): Clause[] {
        const scopes = this.model.globalScopes();
        const out: Clause[] = [];
        for (const [name, fn] of Object.entries(scopes)) {
            if (this.removedScopes.has(name)) continue;
            const nested = new Builder(this.model, this.table);
            fn(nested);
            out.push({ boolean: 'and', build: (eb) => nested.compileWheres(eb, false) ?? sql<SqlBool>`1 = 1` });
        }
        return out;
    }

    /** Folds clauses with SQL precedence: (a AND b) OR (c). */
    compileWheres(eb: AnyEB, withConstraints = true): Expression<SqlBool> | null {
        const fold = (clauses: Clause[]): Expression<SqlBool> | null => {
            if (clauses.length === 0) return null;
            const groups: Expression<SqlBool>[][] = [[]];
            clauses.forEach((c, i) => {
                if (c.boolean === 'or' && i > 0) groups.push([]);
                groups[groups.length - 1].push(c.build(eb));
            });
            const ands = groups.map((g) => (g.length === 1 ? g[0] : eb.and(g)));
            return ands.length === 1 ? ands[0] : eb.or(ands);
        };
        const user = fold(this.wheres);
        if (!withConstraints) return user;
        const fixed = [...this.constraintClauses(), ...this.scopeClauses()].map((c) => c.build(eb));
        if (user) fixed.push(user);
        if (fixed.length === 0) return null;
        return fixed.length === 1 ? fixed[0] : eb.and(fixed);
    }

    /** The FROM (+ joins) the select starts from. Relations override (pivot joins). */
    protected baseSelect(): AnySelect {
        return this.conn().selectFrom(this.table);
    }

    /** Extra columns always selected (pivot columns). */
    protected baseColumns(): (string | RawBuilder<unknown>)[] {
        return [];
    }

    /**
     * The query as a value subquery (`where x in (select ...)`, `where x = (select ...)`):
     * the columns it selected with select()/addSelect(), like Laravel, else none, so a
     * caller can pick them in modifyQuery().
     */
    toSubquery(): AnySelect {
        if (this.columns === null) return this.toKysely(true);
        return this.toKysely(true).select(this.columns.map((c) => (typeof c === 'string' ? (c.endsWith('.*') ? sql.raw(`${quoteIdent(c.slice(0, -2), this.driverName())}.*`) : sql.ref(c)) : c)) as never);
    }

    /** Build the Kysely select. `bare` = no columns (for subqueries that pick their own). */
    toKysely(bare = false): AnySelect {
        let qb = this.baseSelect();
        if (!bare) {
            const cols = this.columns ?? [`${this.table}.*`];
            const all = [...cols, ...this.baseColumns()];
            qb = qb.select(all.map((c) => (typeof c === 'string' ? (c.endsWith('.*') ? sql.raw(`${quoteIdent(c.slice(0, -2), this.driverName())}.*`) : sql.ref(c)) : c)) as never);
        }
        for (const m of this.modifiers) qb = m(qb);
        qb = qb.where((eb) => this.compileWheres(eb) ?? sql<SqlBool>`1 = 1`);
        if (this.distinctValue) qb = qb.distinct();
        if (this.groups.length) qb = qb.groupBy(this.groups as never);
        for (const o of this.orders) qb = qb.orderBy(typeof o.column === 'string' ? sql.ref(o.column) : o.column, o.direction);
        if (this.limitValue !== null) qb = qb.limit(this.limitValue);
        if (this.offsetValue !== null) {
            if (this.limitValue === null && (this.driverName() === 'sqlite' || this.driverName() === 'mysql' || this.driverName() === 'mariadb')) qb = qb.limit(this.driverName() === 'sqlite' ? -1 : Number.MAX_SAFE_INTEGER);
            qb = qb.offset(this.offsetValue);
        }
        if (this.lock && this.driverName() !== 'sqlite') qb = this.lock === 'update' ? qb.forUpdate() : qb.forShare();
        return qb;
    }

    toSql(): { sql: string; parameters: readonly unknown[] } {
        return this.toKysely().compile();
    }

    // -------------------------------------------------------- execution

    /** Rows -> models (relations override to peel pivot columns). */
    protected hydrate(rows: Record<string, unknown>[]): M[] {
        return this.model.hydrate(rows);
    }

    async get(): Promise<M[]> {
        const rows = (await this.toKysely().execute()) as Record<string, unknown>[];
        const models = this.hydrate(rows);
        await (this.model as unknown as { fireRetrieved(models: M[]): Promise<void> }).fireRetrieved(models);
        if (models.length && Object.keys(this.eager).length) await this.model.eagerLoadRelations(models, this.eager);
        return models;
    }

    async first(): Promise<M | null> {
        const [model] = await this.clone().limit(1).get();
        return model ?? null;
    }

    async firstOrFail(): Promise<M> {
        const model = await this.first();
        if (!model) throw new ModelNotFoundException(this.model.name);
        return model;
    }

    async firstWhere(column: string, operatorOrValue?: unknown, value?: unknown): Promise<M | null> {
        return (arguments.length >= 3 ? this.where(column, operatorOrValue, value) : this.where(column, operatorOrValue)).first();
    }

    async sole(): Promise<M> {
        const models = await this.clone().limit(2).get();
        if (models.length === 0) throw new ModelNotFoundException(this.model.name);
        if (models.length > 1) throw new MultipleRecordsFoundException(`${models.length} records were found.`);
        return models[0];
    }

    async find(id: unknown): Promise<M | null> {
        return this.clone().whereKey(id).first();
    }

    async findMany(ids: readonly unknown[]): Promise<M[]> {
        if (ids.length === 0) return [];
        return this.clone().whereKey([...ids]).get();
    }

    async findOrFail(id: unknown): Promise<M> {
        const model = await this.find(id);
        if (!model) throw new ModelNotFoundException(this.model.name, [id]);
        return model;
    }

    private aggregateQuery(expression: RawBuilder<unknown>): AnySelect {
        const copy = this.clone();
        copy.orders = [];
        copy.limitValue = null;
        copy.offsetValue = null;
        copy.columns = null;
        return copy.toKysely(true).select(expression.as('aggregate') as never);
    }

    async count(column = '*'): Promise<number> {
        if (this.groups.length || this.distinctValue) {
            const sub = this.clone().toKysely();
            const row = (await this.conn().selectFrom(sub.as('sub')).select(sql`count(*)`.as('aggregate')).executeTakeFirst()) as { aggregate: unknown } | undefined;
            return Number(row?.aggregate ?? 0);
        }
        const expr = column === '*' ? sql`count(*)` : sql`count(${sql.ref(column)})`;
        const row = (await this.aggregateQuery(expr).executeTakeFirst()) as { aggregate: unknown } | undefined;
        return Number(row?.aggregate ?? 0);
    }

    private async aggregate(fn: 'sum' | 'avg' | 'min' | 'max', column: string): Promise<unknown> {
        const row = (await this.aggregateQuery(sql`${sql.raw(fn)}(${sql.ref(column)})`).executeTakeFirst()) as { aggregate: unknown } | undefined;
        return row?.aggregate ?? null;
    }
    async sum(column: string): Promise<number> {
        return Number((await this.aggregate('sum', column)) ?? 0);
    }
    async avg(column: string): Promise<number | null> {
        const v = await this.aggregate('avg', column);
        return v === null ? null : Number(v);
    }
    async min(column: string): Promise<unknown> {
        return this.aggregate('min', column);
    }
    async max(column: string): Promise<unknown> {
        return this.aggregate('max', column);
    }

    async exists(): Promise<boolean> {
        const copy = this.clone();
        copy.orders = [];
        const row = await copy.toKysely(true).select(sql`1`.as('one')).limit(1).executeTakeFirst();
        return row !== undefined;
    }
    async doesntExist(): Promise<boolean> {
        return !(await this.exists());
    }

    /** pluck('name') -> values (cast like Eloquent); pluck('name', 'id') -> { [id]: name }. */
    async pluck<T = unknown>(column: string, key?: string): Promise<T[]>;
    async pluck<T = unknown>(column: string, key: string): Promise<Record<string, T>>;
    async pluck<T = unknown>(column: string, key?: string): Promise<T[] | Record<string, T>> {
        const copy = this.clone();
        copy.eager = {};
        copy.columns = key ? [column, key] : [column];
        const rows = (await copy.toKysely().execute()) as Record<string, unknown>[];
        const plain = (c: string) => c.split('.').pop() as string;
        const models = this.model.hydrate(rows) as unknown as { getAttribute(k: string): unknown }[];
        if (!key) return models.map((m) => m.getAttribute(plain(column)) as T);
        const out: Record<string, T> = {};
        models.forEach((m) => (out[String(m.getAttribute(plain(key)))] = m.getAttribute(plain(column)) as T));
        return out;
    }

    async value<T = unknown>(column: string): Promise<T | null> {
        const [v] = await this.clone().limit(1).pluck<T>(column);
        return v ?? null;
    }

    /**
     * Mass update (no model events). Adds updated_at like Eloquent's builder, in the
     * model's $dateFormat when it sets one (freshTimestampString).
     */
    async update(values: Record<string, unknown>): Promise<number> {
        this.assertMassWritable('update');
        const set: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(values)) set[k] = normaliseWriteValue(v);
        if (this.model.timestamps && this.model.UPDATED_AT && !(this.model.UPDATED_AT in set)) {
            const format = (this.model as { dateFormat?: string | null }).dateFormat;
            set[this.model.UPDATED_AT] = format ? fromDateTime(now(), format) : now();
        }
        const result = await this.conn()
            .updateTable(this.table)
            .set(set as never)
            .where((eb) => this.compileWheres(eb as AnyEB) ?? sql<SqlBool>`1 = 1`)
            .executeTakeFirst();
        return Number(result.numUpdatedRows ?? 0);
    }

    async increment(column: string, amount = 1, extra: Record<string, unknown> = {}): Promise<number> {
        return this.update({ ...extra, [column]: sql`${sql.ref(column)} + ${amount}` });
    }
    async decrement(column: string, amount = 1, extra: Record<string, unknown> = {}): Promise<number> {
        return this.update({ ...extra, [column]: sql`${sql.ref(column)} - ${amount}` });
    }

    /** update()/delete() only compile the wheres, so refuse rather than touch more rows than asked. */
    protected assertMassWritable(action: string): void {
        if (this.limitValue !== null || this.offsetValue !== null || this.modifiers.length) {
            throw new Error(`Mass ${action}() does not support limit(), offset() or joins.`);
        }
    }

    /** Mass delete (no model events). */
    async delete(): Promise<number> {
        this.assertMassWritable('delete');
        const result = await this.conn()
            .deleteFrom(this.table)
            .where((eb) => this.compileWheres(eb as AnyEB) ?? sql<SqlBool>`1 = 1`)
            .executeTakeFirst();
        return Number(result.numDeletedRows ?? 0);
    }

    /** Query-builder insert (no timestamps, no events). */
    async insert(rows: Record<string, unknown> | Record<string, unknown>[]): Promise<void> {
        const list = (Array.isArray(rows) ? rows : [rows]).map((r) => mapValues(r, normaliseWriteValue));
        if (list.length === 0) return;
        await this.conn().insertInto(this.table).values(list as never).execute();
    }

    /** INSERT ... ON CONFLICT (uniqueBy) DO UPDATE (update columns default to all but uniqueBy). Adds timestamps. */
    async upsert(rows: Record<string, unknown>[], uniqueBy: string[], update?: string[]): Promise<number> {
        if (rows.length === 0) return 0;
        const stamp = now();
        const list = rows.map((r) => {
            const row = mapValues(r, normaliseWriteValue);
            if (this.model.timestamps) {
                if (this.model.CREATED_AT && !(this.model.CREATED_AT in row)) row[this.model.CREATED_AT] = stamp;
                if (this.model.UPDATED_AT && !(this.model.UPDATED_AT in row)) row[this.model.UPDATED_AT] = stamp;
            }
            return row;
        });
        let columns = update ?? Object.keys(list[0]).filter((c) => !uniqueBy.includes(c));
        if (this.model.CREATED_AT && update === undefined) columns = columns.filter((c) => c !== this.model.CREATED_AT);
        if (update !== undefined && this.model.timestamps && this.model.UPDATED_AT && !columns.includes(this.model.UPDATED_AT)) columns = [...columns, this.model.UPDATED_AT];
        const d = this.driverName();
        const q = this.conn().insertInto(this.table).values(list as never);
        const result =
            d === 'mysql' || d === 'mariadb'
                ? await q.onDuplicateKeyUpdate(Object.fromEntries(columns.map((c) => [c, sql`values(${sql.ref(c)})`])) as never).executeTakeFirst()
                : await q
                      .onConflict((oc) => oc.columns(uniqueBy as never).doUpdateSet(Object.fromEntries(columns.map((c) => [c, sql.ref(`excluded.${c}`)])) as never))
                      .executeTakeFirst();
        return Number(result.numInsertedOrUpdatedRows ?? 0);
    }

    async chunk(size: number, callback: (models: M[], page: number) => unknown): Promise<boolean> {
        const base = this.clone();
        if (base.orders.length === 0) base.orderBy(`${this.table}.${this.model.primaryKey}`);
        for (let page = 1; ; page++) {
            const models = await base.clone().forPage(page, size).get();
            if (models.length === 0) break;
            if ((await callback(models, page)) === false) return false;
            if (models.length < size) break;
        }
        return true;
    }

    async each(callback: (model: M) => unknown, size = 1000): Promise<boolean> {
        return this.chunk(size, async (models) => {
            for (const m of models) if ((await callback(m)) === false) return false;
        });
    }

    /** Async iteration in chunks (Laravel `lazy()` / `cursor()`). */
    async *lazy(size = 1000): AsyncGenerator<M> {
        const base = this.clone();
        if (base.orders.length === 0) base.orderBy(`${this.table}.${this.model.primaryKey}`);
        for (let page = 1; ; page++) {
            const models = await base.clone().forPage(page, size).get();
            for (const m of models) yield m;
            if (models.length < size) break;
        }
    }

    /** LengthAwarePaginator-shaped result (toJSON matches Laravel's). */
    async paginate(perPage = 15, page = 1, path = ''): Promise<Paginator<M>> {
        const total = await this.count();
        const data = await this.clone().forPage(page, perPage).get();
        return new Paginator(data, total, perPage, page, path);
    }

    // -------------------------------------------------------- creation through the query (relations constrain)

    /** Attributes a model created through this query starts with (relations set the foreign key). */
    protected creationAttributes(): Record<string, unknown> {
        return {};
    }

    make(attributes: Record<string, unknown> = {}): M {
        const model = new this.model(attributes);
        (model as unknown as { forceFill(a: Record<string, unknown>): unknown }).forceFill(this.creationAttributes());
        return model;
    }

    async create(attributes: Record<string, unknown> = {}): Promise<M> {
        const model = this.make(attributes);
        await (model as unknown as { save(): Promise<boolean> }).save();
        return model;
    }

    async forceCreate(attributes: Record<string, unknown> = {}): Promise<M> {
        const model = new this.model();
        (model as unknown as { forceFill(a: Record<string, unknown>): unknown }).forceFill({ ...attributes, ...this.creationAttributes() });
        await (model as unknown as { save(): Promise<boolean> }).save();
        return model;
    }

    async firstOrNew(search: Record<string, unknown>, values: Record<string, unknown> = {}): Promise<M> {
        return (await this.clone().where(search).first()) ?? this.make({ ...search, ...values });
    }

    async firstOrCreate(search: Record<string, unknown>, values: Record<string, unknown> = {}): Promise<M> {
        return (await this.clone().where(search).first()) ?? this.create({ ...search, ...values });
    }

    async updateOrCreate(search: Record<string, unknown>, values: Record<string, unknown> = {}): Promise<M> {
        const existing = await this.clone().where(search).first();
        if (existing) {
            const m = existing as unknown as { fill(a: Record<string, unknown>): unknown; save(): Promise<boolean> };
            m.fill(values);
            await m.save();
            return existing;
        }
        return this.create({ ...search, ...values });
    }
}

/** Minimal LengthAwarePaginator: `data` plus Laravel's JSON keys. */
export class Paginator<M> {
    constructor(
        readonly data: M[],
        readonly total: number,
        readonly perPage: number,
        readonly currentPage: number,
        readonly path: string,
    ) {}
    get lastPage(): number {
        return Math.max(Math.ceil(this.total / this.perPage), 1);
    }
    items(): M[] {
        return this.data;
    }
    toJSON() {
        const from = this.data.length ? (this.currentPage - 1) * this.perPage + 1 : null;
        const url = (p: number) => `${this.path}?page=${p}`;
        return {
            current_page: this.currentPage,
            data: this.data,
            first_page_url: url(1),
            from,
            last_page: this.lastPage,
            last_page_url: url(this.lastPage),
            next_page_url: this.currentPage < this.lastPage ? url(this.currentPage + 1) : null,
            path: this.path,
            per_page: this.perPage,
            prev_page_url: this.currentPage > 1 ? url(this.currentPage - 1) : null,
            to: from === null ? null : from + this.data.length - 1,
            total: this.total,
        };
    }
}

/** What a relation exposes to whereHas/withCount (structural). */
export interface RelationLike {
    existenceQuery(parentTable: string): AnySelect;
    whereHas(relation: string, callback?: QueryCallback): unknown;
}

function isRaw(v: unknown): v is RawBuilder<unknown> {
    return typeof v === 'object' && v !== null && 'isRawBuilder' in v;
}

function quoteIdent(name: string, d: string = defaultDriver()): string {
    const q = d === 'mysql' || d === 'mariadb' ? '`' : '"';
    return name
        .split('.')
        .map((p) => q + p + q)
        .join('.');
}

export function snake(name: string): string {
    return name.replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase();
}

function mapValues(row: Record<string, unknown>, fn: (v: unknown) => unknown): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) out[k] = fn(v);
    return out;
}

/** Plain objects/arrays become JSON (what a json column wants); everything else is left alone. */
export function normaliseWriteValue(v: unknown): unknown {
    if (v === null || v === undefined) return null;
    if (v instanceof Date || Buffer.isBuffer(v)) return v;
    if (typeof v === 'object' && ('isRawBuilder' in (v as object) || 'toOperationNode' in (v as object))) return v;
    if (Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype) return JSON.stringify(v);
    return v;
}
