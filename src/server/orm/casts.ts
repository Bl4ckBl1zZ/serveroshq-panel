/**
 * Eloquent attribute casts. Raw values are what the database returns
 * (strings for JSON/datetimes, numbers, 0/1 booleans on sqlite); casts turn
 * them into JS values on read and back into storable values on write.
 */
import { Carbon } from '@/server/laravel/carbon';
import { toDbDateTime } from '@/server/db';
import { decryptString, encryptString } from '@/server/laravel/encrypter';
import { isHashed, makeSync } from '@/server/laravel/hash';

/** A custom cast class (Laravel `CastsAttributes`), e.g. App\Casts\WorkflowGraph. */
export interface CastsAttributes<TGet = unknown, TSet = unknown> {
    get(model: unknown, key: string, value: unknown, attributes: Record<string, unknown>): TGet;
    set(model: unknown, key: string, value: TSet, attributes: Record<string, unknown>): unknown;
}

/** A backed enum cast: values are kept as their string/int backing value (see server/enums/enum.ts). */
export interface EnumCast {
    enum: object;
}

export type BuiltinCast =
    | 'int'
    | 'integer'
    | 'float'
    | 'double'
    | 'real'
    | 'string'
    | 'bool'
    | 'boolean'
    | 'array'
    | 'json'
    | 'object'
    | 'collection'
    | 'date'
    | 'datetime'
    | 'immutable_date'
    | 'immutable_datetime'
    | 'timestamp'
    | 'encrypted'
    | 'encrypted:array'
    | 'encrypted:collection'
    | 'encrypted:object'
    | 'hashed'
    | `decimal:${number}`
    | `datetime:${string}`
    | `immutable_datetime:${string}`
    | `date:${string}`;

export type CastType = BuiltinCast | EnumCast | CastsAttributes;

export function enumCast(e: object): EnumCast {
    return { enum: e };
}

export function isDateCast(cast: CastType | undefined): boolean {
    return typeof cast === 'string' && /^(date|datetime|immutable_date|immutable_datetime|custom_datetime)(:|$)/.test(cast);
}

function isCustom(cast: CastType): cast is CastsAttributes {
    return typeof cast === 'object' && 'get' in cast && 'set' in cast;
}

function isEnum(cast: CastType): cast is EnumCast {
    return typeof cast === 'object' && 'enum' in cast;
}

/** Carbon from what the db returned ('Y-m-d H:i:s', 'Y-m-d', ISO, unix seconds). */
export function asDateTime(value: unknown): Carbon {
    if (value instanceof Date) return Carbon.parse(value);
    if (typeof value === 'number') return Carbon.createFromTimestamp(value);
    if (typeof value === 'string' && /^\d+$/.test(value)) return Carbon.createFromTimestamp(Number(value));
    return Carbon.parse(String(value));
}

/** What a datetime attribute stores: 'Y-m-d H:i:s' (UTC), or the model's `$dateFormat`. */
export function fromDateTime(value: unknown, format?: string | null): string | null {
    if (value === null || value === undefined || value === '') return null;
    return format ? asDateTime(value).format(format) : toDbDateTime(asDateTime(value));
}

/** The model class's `$dateFormat` (Model::getDateFormat), if it sets one. */
function dateFormatOf(model: unknown): string | null {
    const cls = (model as { constructor?: { dateFormat?: string | null } } | null)?.constructor;
    return cls?.dateFormat ?? null;
}

function jsonDecode(value: unknown): unknown {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string') return value;
    try {
        return JSON.parse(value);
    } catch {
        return null;
    }
}

/** `name:argument` of each cast, split once: this runs on every attribute read. */
const parsedCasts = new Map<string, readonly [name: string, arg: string | undefined]>();

function parseCast(cast: string): readonly [name: string, arg: string | undefined] {
    let parsed = parsedCasts.get(cast);
    if (parsed === undefined) {
        const [name, arg] = cast.split(/:(.*)/s) as [string, string | undefined];
        parsed = [cast.startsWith('encrypted') ? cast : name, arg];
        parsedCasts.set(cast, parsed);
    }
    return parsed;
}

function decryptOnce(raw: unknown, cache?: Map<string, string>): string {
    const s = String(raw);
    const hit = cache?.get(s);
    if (hit !== undefined) return hit;
    const out = decryptString(s);
    cache?.set(s, out);
    return out;
}

/** Cast a raw attribute for reading. `cache` memoises decryption per raw payload. */
export function castGet(model: unknown, key: string, cast: CastType, raw: unknown, attributes: Record<string, unknown>, cache?: Map<string, string>): unknown {
    if (isCustom(cast)) return cast.get(model, key, raw, attributes);
    if (raw === null || raw === undefined) return raw ?? null;
    if (isEnum(cast)) return raw;
    const [name, arg] = parseCast(cast);
    switch (name) {
        case 'int':
        case 'integer':
            return typeof raw === 'number' ? Math.trunc(raw) : Number.parseInt(String(raw), 10) || 0;
        case 'float':
        case 'double':
        case 'real':
            return Number(raw);
        case 'decimal':
            return Number(raw).toFixed(Number(arg ?? 0));
        case 'string':
            return String(raw);
        case 'bool':
        case 'boolean':
            return raw === true || raw === 1 || raw === '1' || raw === 't' || raw === 'true';
        case 'array':
        case 'json':
        case 'object':
        case 'collection':
            return jsonDecode(raw);
        case 'date':
        case 'immutable_date':
            return asDateTime(raw).startOfDay();
        case 'datetime':
        case 'immutable_datetime':
            return asDateTime(raw);
        case 'timestamp':
            return asDateTime(raw).timestamp;
        case 'encrypted':
            return decryptOnce(raw, cache);
        case 'encrypted:array':
        case 'encrypted:collection':
        case 'encrypted:object':
            return jsonDecode(decryptOnce(raw, cache));
        case 'hashed':
            return raw;
        default:
            return raw;
    }
}

/** Convert a value being assigned into what is stored. */
export function castSet(model: unknown, key: string, cast: CastType, value: unknown, attributes: Record<string, unknown>): unknown {
    if (isCustom(cast)) return cast.set(model, key, value, attributes);
    if (value === null || value === undefined) return null;
    if (isEnum(cast)) return typeof value === 'object' && value !== null && 'value' in value ? (value as { value: unknown }).value : value;
    const [name] = cast.split(':');
    switch (cast.startsWith('encrypted') ? cast : name) {
        case 'array':
        case 'json':
        case 'object':
        case 'collection':
            return JSON.stringify(value);
        case 'date':
        case 'immutable_date':
        case 'datetime':
        case 'immutable_datetime':
            return fromDateTime(value, dateFormatOf(model));
        case 'timestamp':
            return fromDateTime(value, dateFormatOf(model));
        case 'bool':
        case 'boolean':
            if (typeof value === 'string') return !['', '0', 'false', 'f', 'off', 'no'].includes(value.trim().toLowerCase());
            return Boolean(value);
        case 'encrypted':
            return encryptString(String(value));
        case 'encrypted:array':
        case 'encrypted:collection':
        case 'encrypted:object':
            return encryptString(JSON.stringify(value));
        case 'hashed': {
            const s = String(value);
            return isHashed(s) ? s : makeSync(s);
        }
        default:
            return value;
    }
}

/** Laravel serialisation for a cast value inside toArray()/toJSON(). */
export function castSerialize(cast: CastType | undefined, value: unknown): unknown {
    if (value instanceof Carbon) {
        if (typeof cast === 'string') {
            const fmt = /^(?:immutable_)?(?:datetime|date):(.+)$/.exec(cast);
            if (fmt) return value.format(fmt[1]);
        }
        return value.toJSON();
    }
    return value;
}

/** True when two raw values are the same once cast (Model::originalIsEquivalent). */
export function originalIsEquivalent(cast: CastType | undefined, current: unknown, original: unknown): boolean {
    if (current === original) return true;
    if (current === null || current === undefined || original === null || original === undefined) return (current ?? null) === (original ?? null);
    if (cast === undefined) return String(current) === String(original) && typeof current !== 'object';
    if (typeof cast === 'string') {
        if (isDateCast(cast) || cast === 'timestamp') {
            try {
                return asDateTime(current).getTime() === asDateTime(original).getTime();
            } catch {
                return false;
            }
        }
        if (['int', 'integer', 'float', 'double', 'real'].includes(cast) || cast.startsWith('decimal')) return Number(current) === Number(original);
        if (cast === 'bool' || cast === 'boolean') return castGet(null, '', cast, current, {}) === castGet(null, '', cast, original, {});
        if (['array', 'json', 'object', 'collection'].includes(cast)) return JSON.stringify(jsonDecode(current)) === JSON.stringify(jsonDecode(original));
        if (cast.startsWith('encrypted')) {
            try {
                return decryptString(String(current)) === decryptString(String(original));
            } catch {
                return false;
            }
        }
    }
    return String(current) === String(original);
}
