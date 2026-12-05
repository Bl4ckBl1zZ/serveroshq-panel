/**
 * Illuminate\Validation\Concerns\ValidatesAttributes: one function per rule,
 * keyed by the rule's studly name (`validateRequired` -> `Required`).
 * Each gets the validator, the attribute (with placeholders), the value and the
 * parsed parameters, and returns whether the value passes.
 */
import { sql } from 'kysely';
import { db } from '@/server/db';
import { check as hashCheck } from '@/server/laravel/hash';
import { of as bigOf, compare as bigCompare, isMultipleOf } from './bignum';
import { checkdate, createFromFormat, createFromFormatParsed, dateParse, formatDate, parseDateTime, strtotime } from './dates';
import { pregMatch } from './pcre';
import { Exists, Unique, type QueryCondition } from './Rules';
import {
    arrDot,
    arrGet,
    arrHas,
    arrHasAny,
    arrayIsList,
    count,
    dataSet,
    endsWith,
    exists,
    filterInt,
    filterIp,
    filterMac,
    gettype,
    inArray,
    isArray,
    isFile,
    isNumeric,
    keys,
    lower,
    looseEquals,
    mbStrlen,
    mbSubstr,
    phpString,
    phpTrim,
    pregQuote,
    startsWith,
    strIs,
    strictEquals,
    strlen,
    upper,
    values,
    cloneData,
} from './support';
import timezones from './timezones.json';
import type { Validator } from './Validator';

export type RuleFn = (v: Validator, attribute: string, value: unknown, parameters: string[]) => boolean | Promise<boolean>;

export class InvalidArgumentException extends Error {}

function requireParameterCount(n: number, parameters: string[], rule: string): void {
    if (parameters.length < n) throw new InvalidArgumentException(`Validation rule ${rule} requires at least ${n} parameters.`);
}

const ACCEPTED: unknown[] = ['yes', 'on', '1', 1, true, 'true'];
const DECLINED: unknown[] = ['no', 'off', '0', 0, false, 'false'];

/** $this->trim(): trim strings, cast everything else to string. */
function trimValue(value: unknown): string {
    return typeof value === 'string' ? phpTrim(value) : phpString(value);
}

function isDateLike(value: unknown): boolean {
    return typeof value === 'string' || isNumeric(value) || value instanceof Date;
}

// --- helpers shared with the validator ----------------------------------------

/** ValidatesAttributes::getSize. */
export function getSize(v: Validator, attribute: string, value: unknown): string | number {
    const hasNumeric = v.hasRule(attribute, v.numericRules);
    if (isNumeric(value) && hasNumeric) return ensureExponentWithinAllowedRange(trimValue(value));
    if (isArray(value)) return count(value);
    if (isFile(value)) return phpString(value.size / 1024);
    return mbStrlen(value === null || value === undefined ? '' : phpString(value));
}

function ensureExponentWithinAllowedRange(value: string): string {
    if (!/e/i.test(value)) return value;
    const scale = Math.trunc(Number(value.includes('e') ? value.slice(value.indexOf('e') + 1) : value.slice(value.indexOf('E') + 1)) || 0);
    if (!(scale <= 1000 && scale >= -1000)) throw new Error('Scientific notation exponent outside of allowed range.');
    return value;
}

function sizeCompare(size: string | number, parameter: string): number | null {
    const a = bigOf(typeof size === 'number' ? String(size) : size);
    const b = bigOf(phpTrim(parameter));
    if (!a || !b) return null;
    return bigCompare(a, b);
}

/** PHP 8 comparison of two date timestamps (null compares as a boolean). */
function compareTimestamps(first: number | null, second: number | null, operator: string): boolean {
    if (first === null || second === null) {
        const a = first !== null && first !== 0;
        const b = second !== null && second !== 0;
        const cmp = Number(a) - Number(b);
        switch (operator) {
            case '<': return cmp < 0;
            case '>': return cmp > 0;
            case '<=': return cmp <= 0;
            case '>=': return cmp >= 0;
            case '=': return first === second;
        }
        throw new InvalidArgumentException();
    }
    switch (operator) {
        case '<': return first < second;
        case '>': return first > second;
        case '<=': return first <= second;
        case '>=': return first >= second;
        case '=': return first === second;
    }
    throw new InvalidArgumentException();
}

function getDateFormat(v: Validator, attribute: string): string | null {
    const rule = v.getRule(attribute, ['DateFormat']);
    return rule ? rule[1][0] : null;
}

function getDateTimestamp(value: unknown): number | null {
    if (value === null || value === undefined) return null;
    if (!isDateLike(value)) return null;
    return parseDateTime(value);
}

function getDateTimeWithOptionalFormat(format: string, value: unknown): number | null {
    if (typeof value === 'string' || isNumeric(value)) {
        const parsed = createFromFormat(`!${format}`, phpString(value));
        if (parsed !== null) return parsed;
    }
    return getDateTimestamp(value);
}

function checkDateTimeOrder(v: Validator, format: string, first: unknown, second: string, operator: string): boolean {
    const firstDate = getDateTimeWithOptionalFormat(format, first);
    const secondFormat = getDateFormat(v, second) ?? format;
    let secondDate = getDateTimeWithOptionalFormat(secondFormat, second);
    if (secondDate === null) {
        const other = v.getValue(second);
        if (other === null || other === undefined) return true;
        secondDate = getDateTimeWithOptionalFormat(secondFormat, other);
    }
    return firstDate !== null && secondDate !== null && compareTimestamps(firstDate, secondDate, operator);
}

function compareDates(v: Validator, attribute: string, value: unknown, parameters: string[], operator: string): boolean {
    if (!isDateLike(value)) return false;
    const format = getDateFormat(v, attribute);
    if (format) return checkDateTimeOrder(v, format, value, parameters[0], operator);
    let date = getDateTimestamp(parameters[0]);
    if (date === null) date = getDateTimestamp(v.getValue(parameters[0]));
    return compareTimestamps(getDateTimestamp(value), date, operator);
}

/** ValidatesAttributes::parseDependentRuleParameters. */
export function parseDependentRuleParameters(v: Validator, parameters: string[]): [unknown[], unknown] {
    const other = arrGet(v.data, parameters[0]);
    let vals: unknown[] = parameters.slice(1);
    if (v.shouldConvertToBoolean(parameters[0]) || typeof other === 'boolean') {
        vals = vals.map((x) => (x === 'true' ? true : x === 'false' ? false : x));
    }
    if (other === null || other === undefined) {
        vals = vals.map((x) => (typeof x === 'string' && lower(x) === 'null' ? null : x));
    }
    return [vals, other === undefined ? null : other];
}

function dependentMatches(v: Validator, parameters: string[]): boolean {
    const [vals, other] = parseDependentRuleParameters(v, parameters);
    return inArray(other, vals, typeof other === 'boolean' || other === null);
}

function anyFailingRequired(v: Validator, attributes: string[]): boolean {
    return attributes.some((key) => !validateRequired(v, key, v.getValue(key)));
}

function allFailingRequired(v: Validator, attributes: string[]): boolean {
    return attributes.every((key) => !validateRequired(v, key, v.getValue(key)));
}

function validateRequired(_v: Validator, _attribute: string, value: unknown): boolean {
    if (value === null || value === undefined) return false;
    if (typeof value === 'string' && phpTrim(value) === '') return false;
    if (isArray(value) && count(value) < 1) return false;
    return true;
}

function validatePresent(v: Validator, attribute: string): boolean {
    return arrHas(v.data, attribute);
}

function validateMissing(v: Validator, attribute: string): boolean {
    return !arrHas(v.data, attribute);
}

function validateAccepted(v: Validator, attribute: string, value: unknown): boolean {
    return validateRequired(v, attribute, value) && inArray(value, ACCEPTED, true);
}

function validateDeclined(v: Validator, attribute: string, value: unknown): boolean {
    return validateRequired(v, attribute, value) && inArray(value, DECLINED, true);
}

function validateNumeric(_v: Validator, _attribute: string, value: unknown, parameters: string[]): boolean {
    if (parameters[0] === 'strict' && typeof value === 'string') return false;
    return isNumeric(value);
}

function validateIn(v: Validator, attribute: string, value: unknown, parameters: string[]): boolean {
    if (isArray(value) && v.hasRule(attribute, ['Array'])) {
        for (const element of values(value)) if (isArray(element)) return false;
        // array_diff compares string representations.
        const allowed = new Set(parameters.map((p) => phpString(p)));
        return values(value).every((element) => allowed.has(phpString(element)));
    }
    return !isArray(value) && inArray(phpString(value), parameters, true);
}

function isValidFileInstance(value: unknown): boolean {
    return isFile(value);
}

function shouldBlockPhpUpload(v: Validator, value: unknown, parameters: string[]): boolean {
    if (parameters.includes('php')) return false;
    const info = v.fileInfo(value);
    const ext = phpTrim(lower(info?.clientExtension ?? ''));
    return ['php', 'php3', 'php4', 'php5', 'php7', 'php8', 'phtml', 'phar'].includes(ext);
}

function validateMimes(v: Validator, _attribute: string, value: unknown, parameters: string[]): boolean {
    if (!isValidFileInstance(value)) return false;
    if (shouldBlockPhpUpload(v, value, parameters)) return false;
    let params = parameters;
    if (params.includes('jpg') || params.includes('jpeg')) params = [...new Set([...params, 'jpg', 'jpeg'])];
    const info = v.fileInfo(value);
    return info !== null && info.extension !== null && params.includes(info.extension);
}

function parseNamedParameters(parameters: string[]): Record<string, string | null> {
    const out: Record<string, string | null> = {};
    for (const item of parameters) {
        const eq = item.indexOf('=');
        if (eq === -1) out[item] = null;
        else out[item.slice(0, eq)] = item.slice(eq + 1);
    }
    return out;
}

export { parseNamedParameters };

/** sscanf($ratio, '%f/%d') with array_filter + defaults [1, 1]. */
function parseRatio(raw: string): [number, number] {
    const m = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)(?:\/\s*([-+]?\d+))?/.exec(raw);
    let numerator = 1;
    let denominator = 1;
    if (m) {
        const n = Number(m[1]);
        if (n) numerator = n;
        if (m[2] !== undefined && Number(m[2])) denominator = Number(m[2]);
    }
    return [numerator, denominator];
}

function looseNumCompare(param: string | null | undefined, actual: number, op: '!=' | '>' | '<'): boolean {
    if (param === null || param === undefined) return false;
    const p = isNumeric(param) ? Number(phpTrim(param)) : NaN;
    if (Number.isNaN(p)) {
        // PHP 8: int vs non-numeric string compares as strings.
        const s = String(actual);
        if (op === '!=') return s !== param;
        if (op === '>') return param > s;
        return param < s;
    }
    if (op === '!=') return p !== actual;
    if (op === '>') return p > actual;
    return p < actual;
}

function validateDimensions(v: Validator, _attribute: string, value: unknown, parameters: string[]): boolean {
    const info = v.fileInfo(value);
    if (isValidFileInstance(value) && info && ['image/svg+xml', 'image/svg'].includes(info.mimeType)) return true;
    if (!isValidFileInstance(value)) return false;
    const dims = info?.dimensions ?? null;
    if (!dims) return false;
    requireParameterCount(1, parameters, 'dimensions');
    const [width, height] = dims;
    const p = parseNamedParameters(parameters);
    const failsBasic =
        ('width' in p && p.width !== null && looseNumCompare(p.width, width, '!=')) ||
        ('min_width' in p && p.min_width !== null && looseNumCompare(p.min_width, width, '>')) ||
        ('max_width' in p && p.max_width !== null && looseNumCompare(p.max_width, width, '<')) ||
        ('height' in p && p.height !== null && looseNumCompare(p.height, height, '!=')) ||
        ('min_height' in p && p.min_height !== null && looseNumCompare(p.min_height, height, '>')) ||
        ('max_height' in p && p.max_height !== null && looseNumCompare(p.max_height, height, '<'));
    if (failsBasic) return false;
    const precision = 1 / (Math.max((width + height) / 2, height) + 1);
    if (p.ratio !== undefined && p.ratio !== null) {
        const [n, d] = parseRatio(p.ratio);
        if (Math.abs(n / d - width / height) > precision) return false;
    }
    if (p.min_ratio !== undefined && p.min_ratio !== null) {
        const [n, d] = parseRatio(p.min_ratio);
        if (n / d - width / height > precision) return false;
    }
    if (p.max_ratio !== undefined && p.max_ratio !== null) {
        const [n, d] = parseRatio(p.max_ratio);
        if (width / height - n / d > precision) return false;
    }
    return true;
}

// --- database presence ---------------------------------------------------------

function parseTable(table: string): [string | null, string] {
    const dot = table.indexOf('.');
    return dot === -1 ? [null, table] : [table.slice(0, dot), table.slice(dot + 1)];
}

function prepareValue(value: unknown): unknown {
    if (typeof value === 'boolean') return value ? '1' : '0';
    if (typeof value === 'number' && Number.isInteger(value)) return String(value);
    return value;
}

function getExtraConditions(segments: string[]): QueryCondition[] {
    const keyed = new Map<string, string>();
    const extra: QueryCondition[] = [];
    for (let i = 0; i < segments.length; i += 2) {
        const column = segments[i];
        const value = segments[i + 1] ?? '';
        if (!keyed.has(column)) {
            keyed.set(column, value);
            continue;
        }
        extra.push((q) =>
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            value === 'NULL' ? q.where(column as any, 'is', null) : value === 'NOT_NULL' ? q.where(column as any, 'is not', null) : value.startsWith('!') ? q.where(column as any, '!=', mbSubstr(value, 1) as any) : q.where(column as any, '=', value as any),
        );
    }
    return [...[...keyed].map(([column, value]) => ({ column, value })), ...extra];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function addConditions(query: any, conditions: QueryCondition[]): any {
    let q = query;
    for (const condition of conditions) {
        if (typeof condition === 'function') {
            q = condition(q);
            continue;
        }
        const { column, value } = condition;
        if (value === 'NULL') q = q.where(column, 'is', null);
        else if (value === 'NOT_NULL') q = q.where(column, 'is not', null);
        else if (value.startsWith('!')) q = q.where(column, '!=', mbSubstr(value, 1));
        else q = q.where(column, '=', value);
    }
    return q;
}

/** DatabasePresenceVerifier::getCount. */
export async function presenceCount(
    table: string,
    column: string,
    value: unknown,
    excludeId: unknown,
    idColumn: string | null,
    extra: QueryCondition[],
): Promise<number> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let q: any = (db() as any).selectFrom(table).select(sql<number>`count(*)`.as('aggregate')).where(column, '=', prepareValue(value));
    if (excludeId !== null && excludeId !== undefined && excludeId !== 'NULL') q = q.where(idColumn || 'id', '<>', excludeId);
    q = addConditions(q, extra);
    const row = await q.executeTakeFirst();
    return Number(row?.aggregate ?? 0);
}

/** DatabasePresenceVerifier::getMultiCount. */
export async function presenceMultiCount(table: string, column: string, vals: unknown[], extra: QueryCondition[]): Promise<number> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let q: any = (db() as any)
        .selectFrom(table)
        .select(sql<number>`count(distinct ${sql.ref(column)})`.as('aggregate'))
        .where(column, 'in', vals.map(prepareValue));
    q = addConditions(q, extra);
    const row = await q.executeTakeFirst();
    return Number(row?.aggregate ?? 0);
}

function getQueryColumn(v: Validator, parameters: string[], attribute: string): string {
    return parameters[1] !== undefined && parameters[1] !== 'NULL' ? parameters[1] : guessColumnForQuery(v, attribute);
}

function guessColumnForQuery(v: Validator, attribute: string): string {
    const all = [...v.implicitAttributes.values()].flat();
    const last = attribute.split('.').pop()!;
    if (all.includes(attribute) && !isNumeric(last)) return last;
    return attribute;
}

function prepareUniqueId(v: Validator, id: string): unknown {
    let out: unknown = id;
    const m = /\[(.*)\]/.exec(id);
    if (m) out = v.getValue(m[1]);
    if (typeof out === 'string' && lower(out) === 'null') out = null;
    else if (out !== null && lower(phpString(out)) === 'null') out = null;
    if (out !== null) {
        const asInt = filterInt(out);
        if (asInt !== false) out = asInt;
    }
    return out;
}

function stripslashes(value: string): string {
    return value.replace(/\\(.?)/g, (_m, c: string) => (c === '0' ? '\0' : c));
}

// --- distinct ------------------------------------------------------------------

function extractDistinctValues(v: Validator, attribute: string): Map<string, unknown> {
    const explicit = getLeadingExplicitAttributePath(attribute);
    const attributeData = extractDataFromPath(explicit, v.data);
    const pattern = new RegExp(`^${pregQuote(attribute, '#').split('\\*').join('[^.]+')}$`, 'u');
    const out = new Map<string, unknown>();
    if (!isArray(attributeData)) return out;
    for (const [key, value] of arrDot(attributeData)) if (pattern.test(key)) out.set(key, value);
    return out;
}

// --- ValidationData --------------------------------------------------------------

export function getLeadingExplicitAttributePath(attribute: string): string | null {
    const lead = attribute.split('*')[0].replace(/\.+$/, '');
    return lead === '' ? null : lead;
}

export function extractDataFromPath(attribute: string | null, masterData: unknown): Record<string, unknown> | unknown[] {
    if (attribute === null) return cloneData(masterData as Record<string, unknown>);
    const results: Record<string, unknown> = {};
    const missing = Symbol('missing');
    const value = arrGet(masterData, attribute, missing);
    if (value !== missing) {
        const parts = attribute.split('.');
        let cur = results;
        while (parts.length > 1) {
            const p = parts.shift()!;
            cur[p] = {};
            cur = cur[p] as Record<string, unknown>;
        }
        cur[parts[0]] = cloneData(value);
    }
    return results;
}

/** ValidationData::initializeAndGatherData: dotted keys of the data an attribute (with `*`) can touch. */
export function initializeAndGatherData(attribute: string, masterData: Record<string, unknown>): Map<string, unknown> {
    const explicit = getLeadingExplicitAttributePath(attribute);
    let data: unknown = extractDataFromPath(explicit, masterData);
    if (attribute.includes('*') && !attribute.endsWith('*')) data = dataSet(data, attribute, null, true);
    const dotted = isArray(data) ? arrDot(data) : new Map<string, unknown>();
    const pattern = new RegExp(`^${pregQuote(attribute, '/').split('\\*').join('[^\\.]*')}`, 'u');
    const found: string[] = [];
    for (const key of dotted.keys()) {
        const m = pattern.exec(key);
        if (m && !found.includes(m[0])) found.push(m[0]);
    }
    const merged = new Map(dotted);
    for (const key of found) merged.set(key, arrGet(masterData, key));
    return merged;
}

// --- the rules -------------------------------------------------------------------

function sizeRule(compareTo: (cmp: number) => boolean, ruleName: string, minParams = 1) {
    return (v: Validator, attribute: string, value: unknown, parameters: string[]): boolean => {
        requireParameterCount(minParams, parameters, ruleName);
        let size: string | number;
        try {
            size = getSize(v, attribute, value);
        } catch {
            return false;
        }
        const cmp = sizeCompare(size, parameters[0]);
        return cmp === null ? false : compareTo(cmp);
    };
}

function comparisonRule(ruleName: 'Gt' | 'Lt' | 'Gte' | 'Lte', test: (cmp: number) => boolean): RuleFn {
    const snake = ruleName.toLowerCase();
    return (v, attribute, value, parameters) => {
        requireParameterCount(1, parameters, snake);
        const compared = v.getValue(parameters[0]);
        if (isNumeric(v.getValue(attribute))) v.numericRules.push(ruleName);
        if ((compared === null || compared === undefined) && isNumeric(value) && isNumeric(parameters[0])) {
            let size: string | number;
            try {
                size = getSize(v, attribute, value);
            } catch {
                return false;
            }
            const cmp = sizeCompare(size, parameters[0]);
            return cmp === null ? false : test(cmp);
        }
        if (isNumeric(parameters[0])) return false;
        if (v.hasRule(attribute, v.numericRules) && isNumeric(value) && isNumeric(compared)) {
            const cmp = sizeCompare(trimValue(value), trimValue(compared));
            return cmp === null ? false : test(cmp);
        }
        if (gettype(value) !== gettype(compared)) return false;
        try {
            const a = getSize(v, attribute, value);
            const b = getSize(v, attribute, compared);
            const x = Number(a);
            const y = Number(b);
            return test(x === y ? 0 : x < y ? -1 : 1);
        } catch {
            return false;
        }
    };
}

function strOrNumeric(value: unknown): value is string | number {
    return typeof value === 'string' || isNumeric(value);
}

function looseLengthEquals(length: number, param: string): boolean {
    return looseEquals(length, param);
}

function looseGte(length: number, param: string): boolean {
    if (isNumeric(param)) return length >= Number(phpTrim(param));
    return String(length) >= param;
}

function looseLte(length: number, param: string): boolean {
    if (isNumeric(param)) return length <= Number(phpTrim(param));
    return String(length) <= param;
}

export const validators: Record<string, RuleFn> = {
    Accepted: (v, attribute, value) => validateAccepted(v, attribute, value),
    AcceptedIf: (v, attribute, value, parameters) => {
        requireParameterCount(2, parameters, 'accepted_if');
        return dependentMatches(v, parameters) ? validateAccepted(v, attribute, value) : true;
    },
    Declined: (v, attribute, value) => validateDeclined(v, attribute, value),
    DeclinedIf: (v, attribute, value, parameters) => {
        requireParameterCount(2, parameters, 'declined_if');
        return dependentMatches(v, parameters) ? validateDeclined(v, attribute, value) : true;
    },
    Ascii: (_v, _attribute, value) => typeof value === 'string' && /^[\x00-\x7f]*$/.test(value),
    Base64: (_v, _attribute, value) => {
        if (typeof value !== 'string' || value === '') return false;
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value.replace(/[\s]/g, '')) ) return false;
        const decoded = Buffer.from(value, 'base64');
        return decoded.toString('base64') === value;
    },
    Bail: () => true,
    Before: (v, attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'before');
        return compareDates(v, attribute, value, parameters, '<');
    },
    BeforeOrEqual: (v, attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'before_or_equal');
        return compareDates(v, attribute, value, parameters, '<=');
    },
    After: (v, attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'after');
        return compareDates(v, attribute, value, parameters, '>');
    },
    AfterOrEqual: (v, attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'after_or_equal');
        return compareDates(v, attribute, value, parameters, '>=');
    },
    DateEquals: (v, attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'date_equals');
        return compareDates(v, attribute, value, parameters, '=');
    },
    Alpha: (_v, _attribute, value, parameters) => {
        if (parameters[0] === 'ascii') return typeof value === 'string' && /^[a-zA-Z]+$/.test(value);
        return typeof value === 'string' && /^[\p{L}\p{M}]+$/u.test(value);
    },
    AlphaDash: (_v, _attribute, value, parameters) => {
        if (!strOrNumeric(value)) return false;
        const s = phpString(value);
        if (parameters[0] === 'ascii') return /^[a-zA-Z0-9_-]+$/.test(s);
        return /^[\p{L}\p{M}\p{N}_-]+$/u.test(s);
    },
    AlphaNum: (_v, _attribute, value, parameters) => {
        if (!strOrNumeric(value)) return false;
        const s = phpString(value);
        if (parameters[0] === 'ascii') return /^[a-zA-Z0-9]+$/.test(s);
        return /^[\p{L}\p{M}\p{N}]+$/u.test(s);
    },
    Array: (_v, _attribute, value, parameters) => {
        if (!isArray(value)) return false;
        if (parameters.length === 0) return true;
        const allowed = new Set(parameters);
        return keys(value).every((k) => allowed.has(k));
    },
    ArrayKeys: (_v, _attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'array_keys');
        if (!isArray(value)) return false;
        const allowed = new Set(parameters);
        return keys(value).every((k) => allowed.has(k));
    },
    List: (_v, _attribute, value) => isArray(value) && arrayIsList(value),
    RequiredArrayKeys: (_v, _attribute, value, parameters) => {
        if (!isArray(value)) return false;
        return parameters.every((p) => exists(value, p));
    },
    Between: (v, attribute, value, parameters) => {
        requireParameterCount(2, parameters, 'between');
        let size: string | number;
        try {
            size = getSize(v, attribute, value);
        } catch {
            return false;
        }
        const lowCmp = sizeCompare(size, parameters[0]);
        const highCmp = sizeCompare(size, parameters[1]);
        if (lowCmp === null) return false;
        if (lowCmp < 0) return false;
        if (highCmp === null) return false;
        return highCmp <= 0;
    },
    Boolean: (_v, _attribute, value, parameters) => {
        const acceptable: unknown[] = parameters[0] === 'strict' ? [true, false] : [true, false, 0, 1, '0', '1'];
        return inArray(value, acceptable, true);
    },
    Confirmed: (v, attribute, value, parameters) => validators.Same(v, attribute, value, [parameters[0] ?? `${attribute}_confirmation`]) as boolean,
    Contains: (_v, _attribute, value, parameters) => {
        if (!isArray(value)) return false;
        const vals = values(value);
        return parameters.every((p) => inArray(p, vals));
    },
    DoesntContain: (_v, _attribute, value, parameters) => {
        if (!isArray(value)) return false;
        const vals = values(value);
        return parameters.every((p) => !inArray(p, vals, true));
    },
    CurrentPassword: async (v, _attribute, value, parameters) => {
        const hash = await v.currentPasswordHash(parameters[0] ?? null);
        if (hash === null) return false;
        return hashCheck(phpString(value), hash);
    },
    Date: (_v, _attribute, value) => {
        if (value instanceof Date) return true;
        if (!strOrNumeric(value)) return false;
        const s = phpString(value);
        if (strtotime(s) === null) return false;
        const parsed = dateParse(s);
        return checkdate(parsed.month, parsed.day, parsed.year);
    },
    DateFormat: (_v, _attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'date_format');
        if (!strOrNumeric(value)) return false;
        const s = phpString(value);
        for (const format of parameters) {
            const date = createFromFormatParsed(`!${format}`, s);
            if (date !== null && looseEquals(formatDate(date.seconds, format, date.zone, date.micros), s)) return true;
        }
        return false;
    },
    Decimal: (v, attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'decimal');
        if (!validateNumeric(v, attribute, value, [])) return false;
        const m = /^[+-]?\d*\.?(\d*)$/.exec(phpString(value).replace(/\n$/, ''));
        if (!m) return false;
        const decimals = m[1].length;
        if (parameters[1] === undefined) return looseEquals(decimals, parameters[0]);
        return looseGte(decimals, parameters[0]) && looseLte(decimals, parameters[1]);
    },
    Different: (v, _attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'different');
        for (const parameter of parameters) {
            if (arrHas(v.data, parameter)) {
                const other = arrGet(v.data, parameter);
                if (strictEquals(value, other)) return false;
            }
        }
        return true;
    },
    Digits: (_v, _attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'digits');
        if (!(isNumeric(value) || typeof value === 'string')) return false;
        const s = phpString(value);
        return !/[^0-9]/.test(s) && looseLengthEquals(strlen(s), parameters[0]);
    },
    DigitsBetween: (_v, _attribute, value, parameters) => {
        requireParameterCount(2, parameters, 'digits_between');
        if (!strOrNumeric(value)) return false;
        const s = phpString(value);
        const length = strlen(s);
        return !/[^0-9]/.test(s) && looseGte(length, parameters[0]) && looseLte(length, parameters[1]);
    },
    MaxDigits: (_v, _attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'max_digits');
        if (!strOrNumeric(value)) return false;
        const s = phpString(value);
        return !/[^0-9]/.test(s) && looseLte(strlen(s), parameters[0]);
    },
    MinDigits: (_v, _attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'min_digits');
        if (!strOrNumeric(value)) return false;
        const s = phpString(value);
        return !/[^0-9]/.test(s) && looseGte(strlen(s), parameters[0]);
    },
    Dimensions: validateDimensions,
    Distinct: (v, attribute, value, parameters) => {
        const primary = v.getPrimaryAttribute(attribute);
        let all = v.distinctValues.get(primary);
        if (!all) {
            all = extractDistinctValues(v, primary);
            v.distinctValues.set(primary, all);
        }
        const others = [...all].filter(([k]) => k !== attribute).map(([, val]) => val);
        if (parameters.includes('ignore_case') && typeof value === 'string') {
            const needle = value.toLowerCase();
            return !others.some((o) => typeof o !== 'object' && phpString(o).toLowerCase() === needle);
        }
        return !inArray(value, others, parameters.includes('strict'));
    },
    Email: async (_v, _attribute, value, parameters) => (await import('./email')).validateEmailValue(value, parameters),
    Exists: async (v, attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'exists');
        const [, table] = parseTable(parameters[0]);
        const column = getQueryColumn(v, parameters, attribute);
        const expected = isArray(value) ? new Set(values(value).map((x) => phpString(x))).size : 1;
        if (expected === 0) return true;
        const extra = v.currentRule instanceof Exists ? v.currentRule.queryConditions() : getExtraConditions(parameters.slice(2));
        const found = isArray(value) ? await presenceMultiCount(table, column, values(value), extra) : await presenceCount(table, column, value, null, null, extra);
        return found >= expected;
    },
    Unique: async (v, attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'unique');
        const [, table] = parseTable(parameters[0]);
        let idColumn: string | null = null;
        const column = getQueryColumn(v, parameters, attribute);
        let id: unknown = null;
        if (parameters[2] !== undefined) {
            idColumn = parameters[3] ?? 'id';
            id = prepareUniqueId(v, parameters[2]);
            if (id !== null && typeof id === 'string') id = stripslashes(id);
        }
        const extra = v.currentRule instanceof Unique ? v.currentRule.queryConditions() : parameters[4] !== undefined ? getExtraConditions(parameters.slice(4)) : [];
        return (await presenceCount(table, column, value, id, idColumn, extra)) === 0;
    },
    Extensions: (v, _attribute, value, parameters) => {
        if (!isValidFileInstance(value)) return false;
        if (shouldBlockPhpUpload(v, value, parameters)) return false;
        return parameters.includes(lower(v.fileInfo(value)?.clientExtension ?? ''));
    },
    File: (_v, _attribute, value) => isValidFileInstance(value),
    Filled: (v, attribute, value) => (arrHas(v.data, attribute) ? validateRequired(v, attribute, value) : true),
    Gt: comparisonRule('Gt', (c) => c > 0),
    Lt: comparisonRule('Lt', (c) => c < 0),
    Gte: comparisonRule('Gte', (c) => c >= 0),
    Lte: comparisonRule('Lte', (c) => c <= 0),
    Lowercase: (_v, _attribute, value) => typeof value === 'string' && lower(value) === value,
    Uppercase: (_v, _attribute, value) => typeof value === 'string' && upper(value) === value,
    HexColor: (_v, _attribute, value) => typeof value === 'string' && /^#(?:(?:[0-9a-f]{3}){1,2}|(?:[0-9a-f]{4}){1,2})$/i.test(value),
    Image: (v, attribute, value, parameters) => {
        const mimes = ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'avif', 'heic', 'heif'];
        if (parameters.includes('allow_svg')) mimes.push('svg');
        return validateMimes(v, attribute, value, mimes);
    },
    In: validateIn,
    NotIn: (v, attribute, value, parameters) => !validateIn(v, attribute, value, parameters),
    InArray: (v, _attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'in_array');
        const explicit = getLeadingExplicitAttributePath(parameters[0]);
        const attributeData = extractDataFromPath(explicit, v.data);
        const others = [...arrDot(attributeData)].filter(([k]) => strIs(parameters[0], k)).map(([, x]) => x);
        return inArray(value, others, true);
    },
    InArrayKeys: (_v, _attribute, value, parameters) => {
        if (!isArray(value) || parameters.length === 0) return false;
        return parameters.some((p) => exists(value, p));
    },
    Integer: (_v, _attribute, value, parameters) => {
        if (parameters[0] === 'strict') return typeof value === 'number' && Number.isInteger(value);
        return filterInt(value) !== false;
    },
    Ip: (_v, _attribute, value) => filterIp(value),
    Ipv4: (_v, _attribute, value) => filterIp(value, 'ipv4'),
    Ipv6: (_v, _attribute, value) => filterIp(value, 'ipv6'),
    MacAddress: (_v, _attribute, value) => filterMac(value),
    Json: (_v, _attribute, value) => {
        if (isArray(value) || value === null || value === undefined) return false;
        if (typeof value === 'object') return false;
        try {
            JSON.parse(phpString(value));
            return true;
        } catch {
            return false;
        }
    },
    Max: sizeRule((c) => c <= 0, 'max'),
    Min: sizeRule((c) => c >= 0, 'min'),
    Size: sizeRule((c) => c === 0, 'size'),
    Mimes: validateMimes,
    Mimetypes: (v, _attribute, value, parameters) => {
        if (!isValidFileInstance(value)) return false;
        if (shouldBlockPhpUpload(v, value, parameters)) return false;
        const mime = v.fileInfo(value)?.mimeType ?? '';
        return parameters.includes(mime) || parameters.includes(`${mime.split('/')[0]}/*`);
    },
    Missing: (v, attribute) => validateMissing(v, attribute),
    MissingIf: (v, attribute, _value, parameters) => {
        requireParameterCount(2, parameters, 'missing_if');
        return dependentMatches(v, parameters) ? validateMissing(v, attribute) : true;
    },
    MissingUnless: (v, attribute, _value, parameters) => {
        requireParameterCount(2, parameters, 'missing_unless');
        return !dependentMatches(v, parameters) ? validateMissing(v, attribute) : true;
    },
    MissingWith: (v, attribute, _value, parameters) => {
        requireParameterCount(1, parameters, 'missing_with');
        return arrHasAny(v.data, parameters) ? validateMissing(v, attribute) : true;
    },
    MissingWithAll: (v, attribute, _value, parameters) => {
        requireParameterCount(1, parameters, 'missing_with_all');
        return arrHas(v.data, parameters) ? validateMissing(v, attribute) : true;
    },
    MultipleOf: (v, attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'multiple_of');
        if (!validateNumeric(v, attribute, value, []) || !validateNumeric(v, attribute, parameters[0], [])) return false;
        const numerator = bigOf(trimValue(value));
        const denominator = bigOf(trimValue(parameters[0]));
        if (!numerator || !denominator) throw new Error('An error occurred while handling the multiple_of input values.');
        if (numerator.num === 0n && denominator.num === 0n) return false;
        if (numerator.num === 0n) return true;
        if (denominator.num === 0n) return false;
        return isMultipleOf(numerator, denominator);
    },
    Nullable: () => true,
    Numeric: validateNumeric,
    Present: (v, attribute) => validatePresent(v, attribute),
    PresentIf: (v, attribute, _value, parameters) => {
        requireParameterCount(2, parameters, 'present_if');
        return dependentMatches(v, parameters) ? validatePresent(v, attribute) : true;
    },
    PresentUnless: (v, attribute, _value, parameters) => {
        requireParameterCount(2, parameters, 'present_unless');
        return !dependentMatches(v, parameters) ? validatePresent(v, attribute) : true;
    },
    PresentWith: (v, attribute, _value, parameters) => {
        requireParameterCount(1, parameters, 'present_with');
        return arrHasAny(v.data, parameters) ? validatePresent(v, attribute) : true;
    },
    PresentWithAll: (v, attribute, _value, parameters) => {
        requireParameterCount(1, parameters, 'present_with_all');
        return arrHas(v.data, parameters) ? validatePresent(v, attribute) : true;
    },
    Regex: (_v, _attribute, value, parameters) => {
        if (!strOrNumeric(value)) return false;
        requireParameterCount(1, parameters, 'regex');
        return pregMatch(parameters[0], phpString(value));
    },
    NotRegex: (_v, _attribute, value, parameters) => {
        if (!strOrNumeric(value)) return false;
        requireParameterCount(1, parameters, 'not_regex');
        return !pregMatch(parameters[0], phpString(value));
    },
    Required: (v, attribute, value) => validateRequired(v, attribute, value),
    RequiredIf: (v, attribute, value, parameters) => {
        requireParameterCount(2, parameters, 'required_if');
        if (!arrHas(v.data, parameters[0])) return true;
        return dependentMatches(v, parameters) ? validateRequired(v, attribute, value) : true;
    },
    RequiredIfAccepted: (v, attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'required_if_accepted');
        return validateAccepted(v, parameters[0], v.getValue(parameters[0])) ? validateRequired(v, attribute, value) : true;
    },
    RequiredIfDeclined: (v, attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'required_if_declined');
        return validateDeclined(v, parameters[0], v.getValue(parameters[0])) ? validateRequired(v, attribute, value) : true;
    },
    Prohibited: (v, attribute, value) => !validateRequired(v, attribute, value),
    ProhibitedIf: (v, attribute, value, parameters) => {
        requireParameterCount(2, parameters, 'prohibited_if');
        return dependentMatches(v, parameters) ? !validateRequired(v, attribute, value) : true;
    },
    ProhibitedIfAccepted: (v, attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'prohibited_if_accepted');
        return validateAccepted(v, parameters[0], v.getValue(parameters[0])) ? !validateRequired(v, attribute, value) : true;
    },
    ProhibitedIfDeclined: (v, attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'prohibited_if_declined');
        return validateDeclined(v, parameters[0], v.getValue(parameters[0])) ? !validateRequired(v, attribute, value) : true;
    },
    ProhibitedUnless: (v, attribute, value, parameters) => {
        requireParameterCount(2, parameters, 'prohibited_unless');
        return !dependentMatches(v, parameters) ? !validateRequired(v, attribute, value) : true;
    },
    Prohibits: (v, attribute, value, parameters) => {
        if (validateRequired(v, attribute, value)) {
            for (const parameter of parameters) if (validateRequired(v, parameter, arrGet(v.data, parameter))) return false;
        }
        return true;
    },
    Exclude: () => false,
    ExcludeIf: (v, _attribute, _value, parameters) => {
        requireParameterCount(2, parameters, 'exclude_if');
        if (!arrHas(v.data, parameters[0])) return true;
        return !dependentMatches(v, parameters);
    },
    ExcludeUnless: (v, _attribute, _value, parameters) => {
        requireParameterCount(2, parameters, 'exclude_unless');
        return dependentMatches(v, parameters);
    },
    ExcludeWith: (v, _attribute, _value, parameters) => {
        requireParameterCount(1, parameters, 'exclude_with');
        return !arrHas(v.data, parameters[0]);
    },
    ExcludeWithout: (v, _attribute, _value, parameters) => {
        requireParameterCount(1, parameters, 'exclude_without');
        return !anyFailingRequired(v, parameters);
    },
    RequiredUnless: (v, attribute, value, parameters) => {
        requireParameterCount(2, parameters, 'required_unless');
        return !dependentMatches(v, parameters) ? validateRequired(v, attribute, value) : true;
    },
    RequiredWith: (v, attribute, value, parameters) => (!allFailingRequired(v, parameters) ? validateRequired(v, attribute, value) : true),
    RequiredWithAll: (v, attribute, value, parameters) => (!anyFailingRequired(v, parameters) ? validateRequired(v, attribute, value) : true),
    RequiredWithout: (v, attribute, value, parameters) => (anyFailingRequired(v, parameters) ? validateRequired(v, attribute, value) : true),
    RequiredWithoutAll: (v, attribute, value, parameters) => (allFailingRequired(v, parameters) ? validateRequired(v, attribute, value) : true),
    Same: (v, _attribute, value, parameters) => {
        requireParameterCount(1, parameters, 'same');
        return strictEquals(value, arrGet(v.data, parameters[0]));
    },
    Sometimes: () => true,
    StartsWith: (_v, _attribute, value, parameters) => (strOrNumeric(value) ? startsWith(phpString(value), parameters) : false),
    DoesntStartWith: (_v, _attribute, value, parameters) => (strOrNumeric(value) ? !startsWith(phpString(value), parameters) : false),
    EndsWith: (_v, _attribute, value, parameters) => (strOrNumeric(value) ? endsWith(phpString(value), parameters) : false),
    DoesntEndWith: (_v, _attribute, value, parameters) => (strOrNumeric(value) ? !endsWith(phpString(value), parameters) : false),
    String: (_v, _attribute, value) => typeof value === 'string',
    Timezone: (_v, _attribute, value, parameters) => {
        const group = upper(parameters[0] ?? 'ALL');
        if (parameters[1] !== undefined || group === 'PER_COUNTRY') throw new Error('timezone:per_country is not supported (see port/stubs/validation.md)');
        const list = group === 'ABBREVIATIONS' ? undefined : (timezones as unknown as Record<string, string[]>)[group];
        if (!list) throw new Error(`Undefined constant DateTimeZone::${group}`);
        return typeof value === 'string' && list.includes(value);
    },
    Url: (_v, _attribute, value, parameters) => isUrl(value, parameters),
    Ulid: (_v, _attribute, value) => typeof value === 'string' && value.length === 26 && /^[0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{26}$/.test(value) && value[0] <= '7',
    Uuid: (_v, _attribute, value, parameters) => isUuid(value, parameters.length === 1 ? (parameters[0] === 'max' ? 'max' : Math.trunc(Number(parameters[0]) || 0)) : null),
};

// --- Str::isUrl / Str::isUuid --------------------------------------------------------

const DEFAULT_PROTOCOLS =
    'aaa|aaas|about|acap|acct|acd|acr|adiumxtra|adt|afp|afs|aim|amss|android|appdata|apt|ark|attachment|aw|barion|beshare|bitcoin|bitcoincash|blob|bolo|browserext|calculator|callto|cap|cast|casts|chrome|chrome-extension|cid|coap|coap\\+tcp|coap\\+ws|coaps|coaps\\+tcp|coaps\\+ws|com-eventbrite-attendee|content|conti|crid|cvs|dab|data|dav|diaspora|dict|did|dis|dlna-playcontainer|dlna-playsingle|dns|dntp|dpp|drm|drop|dtn|dvb|ed2k|elsi|example|facetime|fax|feed|feedready|file|filesystem|finger|first-run-pen-experience|fish|fm|ftp|fuchsia-pkg|geo|gg|git|gizmoproject|go|gopher|graph|gtalk|h323|ham|hcap|hcp|http|https|hxxp|hxxps|hydrazone|iax|icap|icon|im|imap|info|iotdisco|ipn|ipp|ipps|irc|irc6|ircs|iris|iris\\.beep|iris\\.lwz|iris\\.xpc|iris\\.xpcs|isostore|itms|jabber|jar|jms|keyparc|lastfm|ldap|ldaps|leaptofrogans|lorawan|lvlt|magnet|mailserver|mailto|maps|market|message|mid|mms|modem|mongodb|moz|ms-access|ms-browser-extension|ms-calculator|ms-drive-to|ms-enrollment|ms-excel|ms-eyecontrolspeech|ms-gamebarservices|ms-gamingoverlay|ms-getoffice|ms-help|ms-infopath|ms-inputapp|ms-lockscreencomponent-config|ms-media-stream-id|ms-mixedrealitycapture|ms-mobileplans|ms-officeapp|ms-people|ms-project|ms-powerpoint|ms-publisher|ms-restoretabcompanion|ms-screenclip|ms-screensketch|ms-search|ms-search-repair|ms-secondary-screen-controller|ms-secondary-screen-setup|ms-settings|ms-settings-airplanemode|ms-settings-bluetooth|ms-settings-camera|ms-settings-cellular|ms-settings-cloudstorage|ms-settings-connectabledevices|ms-settings-displays-topology|ms-settings-emailandaccounts|ms-settings-language|ms-settings-location|ms-settings-lock|ms-settings-nfctransactions|ms-settings-notifications|ms-settings-power|ms-settings-privacy|ms-settings-proximity|ms-settings-screenrotation|ms-settings-wifi|ms-settings-workplace|ms-spd|ms-sttoverlay|ms-transit-to|ms-useractivityset|ms-virtualtouchpad|ms-visio|ms-walk-to|ms-whiteboard|ms-whiteboard-cmd|ms-word|msnim|msrp|msrps|mss|mtqp|mumble|mupdate|mvn|news|nfs|ni|nih|nntp|notes|ocf|oid|onenote|onenote-cmd|opaquelocktoken|openpgp4fpr|pack|palm|paparazzi|payto|pkcs11|platform|pop|pres|prospero|proxy|pwid|psyc|pttp|qb|query|redis|rediss|reload|res|resource|rmi|rsync|rtmfp|rtmp|rtsp|rtsps|rtspu|s3|secondlife|service|session|sftp|sgn|shttp|sieve|simpleledger|sip|sips|skype|smb|sms|smtp|snews|snmp|soap\\.beep|soap\\.beeps|soldat|spiffe|spotify|ssh|steam|stun|stuns|submit|svn|tag|teamspeak|tel|teliaeid|telnet|tftp|tg|things|thismessage|tip|tn3270|tool|ts3server|turn|turns|tv|udp|unreal|urn|ut2004|v-event|vemmi|ventrilo|videotex|vnc|view-source|wais|webcal|wpid|ws|wss|wtai|wyciwyg|xcon|xcon-userid|xfire|xmlrpc\\.beep|xmlrpc\\.beeps|xmpp|xri|ymsgr|z39\\.50|z39\\.50r|z39\\.50s';

const IPV6 =
    '(?:(?:(?:(?:(?:(?:(?:[0-9a-f]{1,4})):){6})(?:(?:(?:(?:(?:[0-9a-f]{1,4})):(?:(?:[0-9a-f]{1,4})))|(?:(?:(?:(?:(?:25[0-5]|(?:[1-9]|1[0-9]|2[0-4])?[0-9]))\\.){3}(?:(?:25[0-5]|(?:[1-9]|1[0-9]|2[0-4])?[0-9])))))))|(?:(?:::(?:(?:(?:[0-9a-f]{1,4})):){5})(?:(?:(?:(?:(?:[0-9a-f]{1,4})):(?:(?:[0-9a-f]{1,4})))|(?:(?:(?:(?:(?:25[0-5]|(?:[1-9]|1[0-9]|2[0-4])?[0-9]))\\.){3}(?:(?:25[0-5]|(?:[1-9]|1[0-9]|2[0-4])?[0-9])))))))|(?:(?:(?:(?:(?:[0-9a-f]{1,4})))?::(?:(?:(?:[0-9a-f]{1,4})):){4})(?:(?:(?:(?:(?:[0-9a-f]{1,4})):(?:(?:[0-9a-f]{1,4})))|(?:(?:(?:(?:(?:25[0-5]|(?:[1-9]|1[0-9]|2[0-4])?[0-9]))\\.){3}(?:(?:25[0-5]|(?:[1-9]|1[0-9]|2[0-4])?[0-9])))))))|(?:(?:(?:(?:(?:(?:[0-9a-f]{1,4})):){0,1}(?:(?:[0-9a-f]{1,4})))?::(?:(?:(?:[0-9a-f]{1,4})):){3})(?:(?:(?:(?:(?:[0-9a-f]{1,4})):(?:(?:[0-9a-f]{1,4})))|(?:(?:(?:(?:(?:25[0-5]|(?:[1-9]|1[0-9]|2[0-4])?[0-9]))\\.){3}(?:(?:25[0-5]|(?:[1-9]|1[0-9]|2[0-4])?[0-9])))))))|(?:(?:(?:(?:(?:(?:[0-9a-f]{1,4})):){0,2}(?:(?:[0-9a-f]{1,4})))?::(?:(?:(?:[0-9a-f]{1,4})):){2})(?:(?:(?:(?:(?:[0-9a-f]{1,4})):(?:(?:[0-9a-f]{1,4})))|(?:(?:(?:(?:(?:25[0-5]|(?:[1-9]|1[0-9]|2[0-4])?[0-9]))\\.){3}(?:(?:25[0-5]|(?:[1-9]|1[0-9]|2[0-4])?[0-9])))))))|(?:(?:(?:(?:(?:(?:[0-9a-f]{1,4})):){0,3}(?:(?:[0-9a-f]{1,4})))?::(?:(?:[0-9a-f]{1,4})):)(?:(?:(?:(?:(?:[0-9a-f]{1,4})):(?:(?:[0-9a-f]{1,4})))|(?:(?:(?:(?:(?:25[0-5]|(?:[1-9]|1[0-9]|2[0-4])?[0-9]))\\.){3}(?:(?:25[0-5]|(?:[1-9]|1[0-9]|2[0-4])?[0-9])))))))|(?:(?:(?:(?:(?:(?:[0-9a-f]{1,4})):){0,4}(?:(?:[0-9a-f]{1,4})))?::)(?:(?:(?:(?:(?:[0-9a-f]{1,4})):(?:(?:[0-9a-f]{1,4})))|(?:(?:(?:(?:(?:25[0-5]|(?:[1-9]|1[0-9]|2[0-4])?[0-9]))\\.){3}(?:(?:25[0-5]|(?:[1-9]|1[0-9]|2[0-4])?[0-9])))))))|(?:(?:(?:(?:(?:(?:[0-9a-f]{1,4})):){0,5}(?:(?:[0-9a-f]{1,4})))?::)(?:(?:[0-9a-f]{1,4})))|(?:(?:(?:(?:(?:(?:[0-9a-f]{1,4})):){0,6}(?:(?:[0-9a-f]{1,4})))?::))))';

const urlCache = new Map<string, RegExp>();

/**
 * Str::isUrl. The pattern is Laravel's (from Symfony's UrlValidator), written
 * out of `x` mode by hand: possessive `++` are plain `+` (no class in it can
 * backtrack into what follows), `$` keeps PCRE's "or before a final newline".
 */
export function isUrl(value: unknown, protocols: string[] = []): boolean {
    if (typeof value !== 'string') return false;
    const protocolList = protocols.length === 0 ? DEFAULT_PROTOCOLS : protocols.join('|');
    let re = urlCache.get(protocolList);
    if (!re) {
        const ch = '\\p{L}\\p{N}';
        const source =
            `^(?:${protocolList})://` +
            `(((?:[_.${ch}-]|%[0-9A-Fa-f]{2})+:)?((?:[_.${ch}-]|%[0-9A-Fa-f]{2})+)@)?` +
            '(' +
            `(?:(?:(?:[${ch}\\p{S}\\p{M}\\-_]+\\.)+(?:(?:xn--[a-z0-9-]+)|(?:[${ch}\\p{M}]+)))|[a-z0-9\\-_]+)\\.?` +
            '|\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}' +
            `|\\[${IPV6}\\]` +
            ')' +
            '(:[0-9]+)?' +
            `(?:/(?:[${ch}\\-._~!$&'()*+,;=:@]|%[0-9A-Fa-f]{2})*)*` +
            `(?:\\?(?:[${ch}\\-._~!$&'\\[\\]()*+,;=:@/?]|%[0-9A-Fa-f]{2})*)?` +
            `(?:#(?:[${ch}\\-._~!$&'()*+,;=:@/?]|%[0-9A-Fa-f]{2})*)?` +
            '(?=\\n?$)';
        re = new RegExp(source, 'iu');
        urlCache.set(protocolList, re);
    }
    return re.test(value);
}

/** Str::isUuid($value, $version). */
export function isUuid(value: unknown, version: number | 'max' | null): boolean {
    if (typeof value !== 'string') return false;
    if (version === null) return /^[\da-fA-F]{8}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{4}-[\da-fA-F]{12}$/.test(value);
    const hex = value.replace(/^urn:uuid:/i, '').replace(/[{}]/g, '');
    if (!/^[\da-fA-F]{8}-?[\da-fA-F]{4}-?[\da-fA-F]{4}-?[\da-fA-F]{4}-?[\da-fA-F]{12}$/.test(hex)) return false;
    const plain = hex.replace(/-/g, '').toLowerCase();
    if (version === 0) return plain === '0'.repeat(32);
    if (version === 'max') return plain === 'f'.repeat(32);
    const variantNibble = parseInt(plain[16], 16);
    const isRfc = (variantNibble & 0xc) === 0x8;
    if (!isRfc) return false;
    return parseInt(plain[12], 16) === version;
}
