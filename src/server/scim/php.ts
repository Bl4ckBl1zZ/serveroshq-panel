/**
 * PHP array semantics the SCIM code leans on (app/Scim treats decoded JSON as PHP arrays).
 * A JSON object decodes to a plain object here and an array to an array; an empty object
 * counts as a list, as PHP's `[]` does (json_decode('{}', true) is `[]` there).
 */

export type ScimObject = Record<string, unknown>;

/** A plain object (a PHP array with string keys, or an empty one). */
export function isObject(value: unknown): value is ScimObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** is_array(). */
export function isArray(value: unknown): value is unknown[] | ScimObject {
    return Array.isArray(value) || isObject(value);
}

/** array_is_list() on an array: a list, or an empty array. */
export function isList(value: unknown): boolean {
    return Array.isArray(value) || (isObject(value) && Object.keys(value).length === 0);
}

/** is_array($v) && !array_is_list($v): an object with at least one key. */
export function isAssoc(value: unknown): value is ScimObject {
    return isObject(value) && Object.keys(value).length > 0;
}

/** $v === [] */
export function isEmptyArray(value: unknown): boolean {
    return Array.isArray(value) ? value.length === 0 : isObject(value) && Object.keys(value).length === 0;
}

/** The items of a list (an empty object is an empty list). */
export function listOf(value: unknown): unknown[] {
    return Array.isArray(value) ? value : [];
}

/** is_scalar(). */
export function isScalar(value: unknown): value is string | number | boolean {
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/** is_numeric(): a number, or a string PHP reads as one (leading whitespace allowed, trailing too). */
export function isNumeric(value: unknown): boolean {
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value !== 'string') return false;
    return /^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?[ \t\n\r\v\f]*$/.test(value);
}

/** (string) $v for a scalar. */
export function phpString(value: unknown): string {
    if (value === true) return '1';
    if (value === false || value === null || value === undefined) return '';
    return String(value);
}

/** strcmp(): byte order, as PHP compares strings. */
export function strcmp(a: string, b: string): number {
    return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/** strcasecmp() === 0, for ASCII names. */
export function sameName(a: string, b: string): boolean {
    return a.toLowerCase() === b.toLowerCase();
}

/** mb_substr($s, 0, $n). */
export function mbCut(value: string, length: number): string {
    return Array.from(value).slice(0, length).join('');
}

/** mb_strlen(). */
export function mbLength(value: string): number {
    return Array.from(value).length;
}

/** A deep copy of decoded JSON. */
export function copy<T>(value: T): T {
    return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/** === between two decoded JSON values (same keys in the same order, same types). */
export function identical(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}
