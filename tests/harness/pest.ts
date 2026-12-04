/**
 * Pest naming helpers so ported tests keep the exact names parity matches on.
 *
 *   // Pest: it('reads cron', fn ($cron, $words) => ...)->with([['@daily', 'every day'], ...]);
 *   pestIt('reads cron', [['@daily', 'every day']], async (cron, words) => { ... });
 *   //   -> "reads cron with data set \"('@daily', 'every day')\""
 *   // Named datasets: pestIt('x', { 'carrier NAT': ['100.64.0.1'] }, fn) -> "x with data set \"dataset \"carrier NAT\"\""
 *
 * Use `it(...)` for `it()` tests and `test(...)` for `test()` tests; describe() blocks keep their text.
 * When a label can't be derived (enums, objects, floats like 1.0), pass the label from
 * port/manifest/test_results.json as the key of a `labelled` record: pestIt(name, labelled({ "(App\\Enums\\Plan Enum (Business, 'business'))": [Plan.Business] }), fn).
 */
import { it, test } from 'vitest';

const MAX_ITEMS = 3;
const MAX_STRING = 40;

function shorten(s: string): string {
    const flat = s.replace(/[\r\n]/g, '');
    const chars = [...flat];
    if (chars.length > MAX_STRING) return chars.slice(0, MAX_STRING - 10).join('') + '…' + chars.slice(-7).join('');
    return flat;
}

/** sebastian/exporter shortenedExport + Pest's map ('...' -> '…'). */
export function exportValue(value: unknown): string {
    if (value === null || value === undefined) return 'null';
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (typeof value === 'number') return Number.isNaN(value) ? 'NAN' : !Number.isFinite(value) ? (value > 0 ? 'INF' : '-INF') : String(value);
    if (typeof value === 'string') return shorten(`'${value.replace(/\r\n/g, '\\r\\n').replace(/\n/g, '\\n')}'`);
    if (Array.isArray(value) || typeof value === 'object') return `[${exportList(Object.values(value as object))}]`;
    return String(value);
}

function exportList(values: unknown[]): string {
    const out: string[] = [];
    values.forEach((v, i) => {
        if (i === MAX_ITEMS) out.push('…');
        if (i >= MAX_ITEMS) return;
        out.push(Array.isArray(v) || (v !== null && typeof v === 'object') ? `[${exportList(Object.values(v as object))}]` : exportValue(v));
    });
    return out.join(', ');
}

/** The data set description Pest appends: `(...)` for list datasets, `dataset "key"` for named ones. */
export function pestLabel(key: string | number, args: unknown[]): string {
    return typeof key === 'number' ? `(${exportList(args)})` : `dataset "${key}"`;
}

const LABELLED = Symbol('labelled');
/** Cases whose keys are already full labels (copied from test_results.json). */
export function labelled<T extends unknown[]>(cases: Record<string, T>): Record<string, T> & { [LABELLED]: true } {
    return Object.assign({ ...cases }, { [LABELLED]: true as const });
}

type Cases<T extends unknown[]> = T[] | Record<string, T>;

function expand<T extends unknown[]>(cases: Cases<T> | (readonly unknown[])[]): [string, T][] {
    if (Array.isArray(cases)) return cases.map((args, i) => [pestLabel(i, (Array.isArray(args) ? args : [args]) as unknown[]), (Array.isArray(args) ? args : [args]) as T]);
    const isLabelled = LABELLED in cases;
    return Object.entries(cases).map(([k, args]) => [isLabelled ? k : pestLabel(k, args as unknown[]), (Array.isArray(args) ? args : [args]) as T]);
}

/** `it(name)->with(dataset)`: one Vitest test per data set, named like Pest. */
export function pestIt<T extends unknown[]>(name: string, cases: Cases<T>, fn: (...args: T) => unknown): void {
    for (const [label, args] of expand(cases)) it(`${name} with data set "${label}"`, () => fn(...args) as Promise<void>);
}

/** `test(name)->with(dataset)`. */
export function pestTest<T extends unknown[]>(name: string, cases: Cases<T>, fn: (...args: T) => unknown): void {
    for (const [label, args] of expand(cases)) test(`${name} with data set "${label}"`, () => fn(...args) as Promise<void>);
}

/** `test(name)->with(dataset)` not ported yet: one todo per data set, named like Pest (parity counts them as missing). */
export function pestTodo<T extends unknown[]>(name: string, cases: Cases<T>): void {
    for (const [label] of expand(cases)) test.todo(`${name} with data set "${label}"`);
}
