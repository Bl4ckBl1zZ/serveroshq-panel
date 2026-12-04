/**
 * Illuminate\Validation\Rule and the rule objects it builds.
 *
 *   Rule.in(['a', 'b'])                         // 'in:"a","b"'
 *   Rule.unique('users', 'email').ignore(id).where('workspace_id', ws.id)
 *   Rule.exists('machines', 'id').where('workspace_id', ws.id).whereNull('deleted_at')
 *   Rule.enum(MachineEnvironment)              // a backedEnum() const object, or any { cases() }
 *   Rule.requiredIf(() => cond)
 *   Rule.dimensions({ max_width: 4000 })
 *
 * Objects that Laravel casts to a rule string implement `toRuleString()`; the
 * validator parses that string, and keeps the object as the "current rule" so
 * `unique`/`exists` can apply their where clauses and closures.
 */
import type { SelectQueryBuilder } from 'kysely';
import { phpString } from './support';

/** A Kysely select builder passed to Rule.unique/exists `using()` / `where(fn)` callbacks. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type QueryCallback = (query: SelectQueryBuilder<any, any, any>) => SelectQueryBuilder<any, any, any>;

/** A rule object Laravel turns into a rule string (In, NotIn, Unique, Exists, RequiredIf, Dimensions, ArrayRule). */
export interface StringableRule {
    toRuleString(): string;
    /** True for rule chains whose string holds several rules joined by '|' (ArrayRule). */
    readonly explodes?: boolean;
}

export function isStringableRule(value: unknown): value is StringableRule {
    return typeof value === 'object' && value !== null && typeof (value as StringableRule).toRuleString === 'function';
}

type Scalar = string | number | boolean | null | { value: string | number };

function enumValue(value: unknown): unknown {
    if (value !== null && typeof value === 'object' && 'value' in value) return (value as { value: unknown }).value;
    return value;
}

function quote(value: unknown): string {
    return `"${phpString(enumValue(value)).replace(/"/g, '""')}"`;
}

export class In implements StringableRule {
    protected rule = 'in';
    readonly values: Scalar[];

    constructor(values: Scalar[] | Scalar, ...rest: Scalar[]) {
        this.values = Array.isArray(values) ? values : [values, ...rest];
    }

    toRuleString(): string {
        return `${this.rule}:${this.values.map(quote).join(',')}`;
    }

    toString(): string {
        return this.toRuleString();
    }
}

export class NotIn extends In {
    protected override rule = 'not_in';
}

interface Where {
    column: string;
    operator: '=' | '!=' | 'NULL' | 'NOT_NULL';
    value: string | null;
}

/** A where condition the presence verifier applies: a column => value pair, or a query callback. */
export type QueryCondition = { column: string; value: string } | QueryCallback;

/** The DatabaseRule trait shared by Unique and Exists. */
abstract class DatabaseRule implements StringableRule {
    protected wheres: Where[] = [];
    protected usingCallbacks: QueryCallback[] = [];

    constructor(
        readonly table: string,
        readonly column: string = 'NULL',
    ) {}

    abstract toRuleString(): string;

    where(column: string | QueryCallback, value?: unknown): this {
        if (typeof column === 'function') return this.using(column);
        if (Array.isArray(value)) return this.whereIn(column, value);
        if (value === null || value === undefined) return this.whereNull(column);
        let v = enumValue(value);
        if (v === false) v = 0;
        this.wheres.push({ column, operator: '=', value: phpString(v) });
        return this;
    }

    whereNot(column: string, value: unknown): this {
        if (Array.isArray(value)) return this.whereNotIn(column, value);
        let v = enumValue(value);
        if (v === false) v = 0;
        this.wheres.push({ column, operator: '!=', value: phpString(v) });
        return this;
    }

    whereNull(column: string): this {
        this.wheres.push({ column, operator: 'NULL', value: null });
        return this;
    }

    whereNotNull(column: string): this {
        this.wheres.push({ column, operator: 'NOT_NULL', value: null });
        return this;
    }

    whereIn(column: string, values: unknown[]): this {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return this.using((q) => q.where(column as any, 'in', values.map((v) => enumValue(v)) as any));
    }

    whereNotIn(column: string, values: unknown[]): this {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return this.using((q) => q.where(column as any, 'not in', values.map((v) => enumValue(v)) as any));
    }

    withoutTrashed(deletedAtColumn = 'deleted_at'): this {
        return this.whereNull(deletedAtColumn);
    }

    onlyTrashed(deletedAtColumn = 'deleted_at'): this {
        return this.whereNotNull(deletedAtColumn);
    }

    using(callback: QueryCallback): this {
        this.usingCallbacks.push(callback);
        return this;
    }

    /** DatabaseRule::queryConditions(), as an ordered list. */
    queryConditions(): QueryCondition[] {
        const keyed = new Map<string, string>();
        const extra: QueryCallback[] = [];
        for (const { column, operator, value } of this.wheres) {
            if (operator === '=' && (value === 'NULL' || value === 'NOT_NULL' || (value ?? '').startsWith('!'))) {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                extra.push((q) => q.where(column as any, '=', value as any));
            } else if (keyed.has(column)) {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                extra.push((q) => (operator === 'NULL' ? q.where(column as any, 'is', null) : operator === 'NOT_NULL' ? q.where(column as any, 'is not', null) : q.where(column as any, operator === '!=' ? '!=' : '=', value as any)));
            } else {
                keyed.set(column, DatabaseRule.formatWhereValue(operator, value));
            }
        }
        return [...[...keyed].map(([column, value]) => ({ column, value })), ...extra, ...this.usingCallbacks];
    }

    hasQueryConditions(): boolean {
        return this.wheres.length > 0 || this.usingCallbacks.length > 0;
    }

    protected static formatWhereValue(operator: Where['operator'], value: string | null): string {
        if (operator === '=') return value ?? '';
        if (operator === '!=') return `!${value}`;
        return operator;
    }

    protected formatWheres(): string {
        return this.wheres.map((w) => `${w.column},"${DatabaseRule.formatWhereValue(w.operator, w.value).replace(/"/g, '""')}"`).join(',');
    }

    toString(): string {
        return this.toRuleString();
    }
}

function rtrimComma(s: string): string {
    return s.replace(/,+$/, '');
}

export class Unique extends DatabaseRule {
    protected ignoreValue: unknown = null;
    protected idColumn = 'id';

    /** Ignore a row by id (or a model: its key). `null` ignores nothing. */
    ignore(id: unknown, idColumn?: string | null): this {
        if (id !== null && typeof id === 'object' && 'getKey' in id && typeof (id as { getKey: unknown }).getKey === 'function') {
            return this.ignoreModel(id as { getKey(): unknown; getKeyName?(): string }, idColumn);
        }
        this.ignoreValue = id;
        this.idColumn = idColumn ?? 'id';
        return this;
    }

    ignoreModel(model: { getKey(): unknown; getKeyName?(): string } & Record<string, unknown>, idColumn?: string | null): this {
        this.idColumn = idColumn ?? model.getKeyName?.() ?? 'id';
        this.ignoreValue = idColumn ? model[idColumn] : model.getKey();
        return this;
    }

    toRuleString(): string {
        const ignore = this.ignoreValue !== null && this.ignoreValue !== undefined && this.ignoreValue !== false && this.ignoreValue !== 0 && this.ignoreValue !== '' && this.ignoreValue !== '0'
            ? `"${phpString(this.ignoreValue).replace(/([\\'"\0])/g, '\\$1')}"`
            : 'NULL';
        return rtrimComma(`unique:${this.table},${this.column},${ignore},${this.idColumn},${this.formatWheres()}`);
    }
}

export class Exists extends DatabaseRule {
    toRuleString(): string {
        return rtrimComma(`exists:${this.table},${this.column},${this.formatWheres()}`);
    }
}

export class RequiredIf implements StringableRule {
    readonly condition: boolean | (() => boolean);

    constructor(condition: boolean | null | (() => boolean)) {
        if (condition === null) condition = false;
        if (typeof condition !== 'function' && typeof condition !== 'boolean') throw new Error('The provided condition must be a callable or boolean.');
        this.condition = condition;
    }

    toRuleString(): string {
        const passes = typeof this.condition === 'function' ? this.condition() : this.condition;
        return passes ? 'required' : '';
    }
}

export class ProhibitedIf extends RequiredIf {
    override toRuleString(): string {
        const passes = typeof this.condition === 'function' ? this.condition() : this.condition;
        return passes ? 'prohibited' : '';
    }
}

export class ExcludeIf extends RequiredIf {
    override toRuleString(): string {
        const passes = typeof this.condition === 'function' ? this.condition() : this.condition;
        return passes ? 'exclude' : '';
    }
}

export class Dimensions implements StringableRule {
    constructor(protected constraints: Record<string, string | number> = {}) {}

    width(v: number): this {
        this.constraints.width = v;
        return this;
    }
    height(v: number): this {
        this.constraints.height = v;
        return this;
    }
    minWidth(v: number): this {
        this.constraints.min_width = v;
        return this;
    }
    minHeight(v: number): this {
        this.constraints.min_height = v;
        return this;
    }
    maxWidth(v: number): this {
        this.constraints.max_width = v;
        return this;
    }
    maxHeight(v: number): this {
        this.constraints.max_height = v;
        return this;
    }
    ratio(v: number | string): this {
        this.constraints.ratio = v;
        return this;
    }
    minRatio(v: number | string): this {
        this.constraints.min_ratio = v;
        return this;
    }
    maxRatio(v: number | string): this {
        this.constraints.max_ratio = v;
        return this;
    }
    ratioBetween(min: number | string, max: number | string): this {
        this.constraints.min_ratio = min;
        this.constraints.max_ratio = max;
        return this;
    }

    toRuleString(): string {
        const parts = Object.entries(this.constraints).map(([k, v]) => `${k}=${phpString(v)}`);
        return `dimensions:${parts.join(',')}`;
    }
}

export class ArrayRule implements StringableRule {
    readonly explodes = true;
    protected constraints: string[] = [];
    readonly keys: Scalar[];

    constructor(keys?: Scalar[] | null) {
        this.keys = keys ?? [];
    }

    between(min: number, max: number): this {
        this.constraints.push(`between:${min},${max}`);
        return this;
    }
    exactly(value: number): this {
        this.constraints.push(`size:${value}`);
        return this;
    }
    max(value: number): this {
        this.constraints.push(`max:${value}`);
        return this;
    }
    min(value: number): this {
        this.constraints.push(`min:${value}`);
        return this;
    }

    toRuleString(): string {
        const base = this.keys.length === 0 ? 'array' : `array:${this.keys.map((k) => phpString(enumValue(k))).join(',')}`;
        return [...new Set([base, ...this.constraints])].join('|');
    }
}

/** An enum-like type: a backedEnum() const object (with cases()/tryFrom()), or a plain TS enum / record of cases. */
export type EnumType = { cases(): (string | number)[] } | Record<string, string | number>;

function enumCases(type: EnumType): (string | number)[] {
    if (typeof (type as { cases?: unknown }).cases === 'function') return (type as { cases(): (string | number)[] }).cases();
    const values = Object.values(type as Record<string, string | number>);
    // Numeric TS enums carry a reverse mapping (value -> name); keep the values only.
    const numeric = values.filter((v) => typeof v === 'number');
    return numeric.length > 0 ? numeric : values;
}

/** Illuminate\Validation\Rules\Enum (a Rule object, not a string rule). */
export class Enum {
    readonly ruleClass = 'Illuminate\\Validation\\Rules\\Enum';
    protected onlyValues: unknown[] = [];
    protected exceptValues: unknown[] = [];
    protected validator: { translate(key: string): unknown } | null = null;

    constructor(readonly type: EnumType) {}

    only(values: unknown | unknown[]): this {
        this.onlyValues = Array.isArray(values) ? values : [values];
        return this;
    }

    except(values: unknown | unknown[]): this {
        this.exceptValues = Array.isArray(values) ? values : [values];
        return this;
    }

    /** tryFrom() with PHP's coercion for a backed enum called from non-strict code. */
    protected tryFrom(value: unknown): string | number | null {
        const cases = enumCases(this.type);
        const intBacked = cases.length > 0 && typeof cases[0] === 'number';
        let coerced: unknown = value;
        if (intBacked) {
            if (typeof value === 'string' && /^[+-]?\d+$/.test(value.trim())) coerced = Number(value);
            else if (typeof value === 'boolean') coerced = value ? 1 : 0;
            else if (typeof value === 'number' && Number.isInteger(value)) coerced = value;
            else return null;
        } else {
            if (typeof value === 'number' || typeof value === 'boolean') coerced = phpString(value);
            else if (typeof value !== 'string') return null;
        }
        return cases.includes(coerced as string | number) ? (coerced as string | number) : null;
    }

    passes(_attribute: string, value: unknown): boolean {
        if (value === null || value === undefined) return false;
        const hit = this.tryFrom(enumValue(value));
        if (hit === null) return false;
        if (this.onlyValues.length > 0) return this.onlyValues.map(enumValue).includes(hit);
        if (this.exceptValues.length > 0) return !this.exceptValues.map(enumValue).includes(hit);
        return true;
    }

    setValidator(validator: { translate(key: string): unknown }): this {
        this.validator = validator;
        return this;
    }

    message(): string | string[] {
        const message = this.validator?.translate('validation.enum');
        return message === 'validation.enum' || message === undefined ? ['The selected :attribute is invalid.'] : (message as string);
    }

    toRuleString(): string {
        const cases = this.onlyValues.length > 0 ? this.onlyValues.map(enumValue) : enumCases(this.type).filter((c) => !this.exceptValues.map(enumValue).includes(c));
        return `in:${cases.map(quote).join(',')}`;
    }
}

/** The Rule facade. */
export const Rule = {
    in: (values: Scalar[] | Scalar, ...rest: Scalar[]) => new In(values, ...rest),
    notIn: (values: Scalar[] | Scalar, ...rest: Scalar[]) => new NotIn(values, ...rest),
    unique: (table: string, column = 'NULL') => new Unique(table, column),
    exists: (table: string, column = 'NULL') => new Exists(table, column),
    enum: (type: EnumType) => new Enum(type),
    requiredIf: (condition: boolean | null | (() => boolean)) => new RequiredIf(condition),
    prohibitedIf: (condition: boolean | null | (() => boolean)) => new ProhibitedIf(condition),
    excludeIf: (condition: boolean | null | (() => boolean)) => new ExcludeIf(condition),
    dimensions: (constraints: Record<string, string | number> = {}) => new Dimensions(constraints),
    array: (keys?: Scalar[] | null) => new ArrayRule(keys),
};
