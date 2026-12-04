/**
 * scripts/lang.php: keeps lang/*.json in one order (byte order of the English
 * key), so two pull requests that each add strings rarely touch the same lines.
 *
 *   langUnsorted(root)               // files not written the way `sort` would write them
 *   langEncode(langSorted(entries))  // what `composer lang:sort` writes
 *
 * Entries are ordered [key, value] pairs, because a JS object would reorder
 * integer-like keys ("404") and PHP's arrays keep them where they are.
 */
import fs from 'node:fs';
import path from 'node:path';

export type LangValue = string | number | boolean | null | LangEntries | LangValue[];
export type LangEntries = [string, LangValue][];

/** lang/*.json under a root, sorted. */
export function langFiles(root: string): string[] {
    const dir = path.join(root, 'lang');
    if (!fs.existsSync(dir)) return [];
    return fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => path.join(dir, f))
        .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

/** uksort with strcmp on the keys as strings: plain byte order. */
export function langSorted(entries: LangEntries): LangEntries {
    return [...entries].sort(([a], [b]) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
}

function encodeString(value: string): string {
    let out = '"';
    for (const ch of value) {
        const code = ch.codePointAt(0)!;
        if (ch === '"') out += '\\"';
        else if (ch === '\\') out += '\\\\';
        else if (ch === '\n') out += '\\n';
        else if (ch === '\r') out += '\\r';
        else if (ch === '\t') out += '\\t';
        else if (ch === '\b') out += '\\b';
        else if (ch === '\f') out += '\\f';
        else if (code < 0x20 || code === 0x2028 || code === 0x2029) out += `\\u${code.toString(16).padStart(4, '0')}`;
        else out += ch;
    }
    return `${out}"`;
}

function isEntries(value: LangValue): value is LangEntries {
    return Array.isArray(value) && value.every((e) => Array.isArray(e) && e.length === 2 && typeof e[0] === 'string') && (value as unknown[]).length > 0 && (value as unknown as { __entries?: true }).__entries === true;
}

function encodeValue(value: LangValue, indent: string): string {
    if (value === null) return 'null';
    if (typeof value === 'string') return encodeString(value);
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    // JSON_FORCE_OBJECT: lists are objects keyed 0..n-1 too.
    const pairs: LangEntries = isEntries(value) ? value : (value as LangValue[]).map((v, i) => [String(i), v]);
    if (pairs.length === 0) return '{}';
    const inner = `${indent}    `;
    return `{\n${pairs.map(([k, v]) => `${inner}${encodeString(k)}: ${encodeValue(v, inner)}`).join(',\n')}\n${indent}}`;
}

function markEntries(entries: LangEntries): LangEntries {
    Object.defineProperty(entries, '__entries', { value: true, enumerable: false });
    return entries;
}

/** json_encode(..., PRETTY_PRINT | UNESCAPED_UNICODE | UNESCAPED_SLASHES | FORCE_OBJECT)."\n" */
export function langEncode(entries: LangEntries): string {
    return `${encodeValue(markEntries([...entries]), '')}\n`;
}

/** json_decode($json, true) keeping key order. */
export function langDecode(json: string): LangEntries {
    let i = 0;
    const ws = () => {
        while (i < json.length && ' \t\n\r'.includes(json[i])) i++;
    };
    const fail = (): never => {
        throw new SyntaxError(`Syntax error at ${i}`);
    };
    const parseString = (): string => {
        const start = i;
        i++;
        while (i < json.length && json[i] !== '"') i += json[i] === '\\' ? 2 : 1;
        if (i >= json.length) fail();
        i++;
        return JSON.parse(json.slice(start, i)) as string;
    };
    const parseValue = (): LangValue => {
        ws();
        const ch = json[i];
        if (ch === '{') {
            i++;
            const entries: LangEntries = [];
            ws();
            if (json[i] === '}') {
                i++;
                return markEntries(entries);
            }
            for (;;) {
                ws();
                if (json[i] !== '"') fail();
                const key = parseString();
                ws();
                if (json[i] !== ':') fail();
                i++;
                const value = parseValue();
                const existing = entries.findIndex(([k]) => k === key);
                if (existing === -1) entries.push([key, value]);
                else entries[existing] = [key, value];
                ws();
                if (json[i] === ',') {
                    i++;
                    continue;
                }
                if (json[i] === '}') {
                    i++;
                    return markEntries(entries);
                }
                fail();
            }
        }
        if (ch === '[') {
            i++;
            const list: LangValue[] = [];
            ws();
            if (json[i] === ']') {
                i++;
                return list;
            }
            for (;;) {
                list.push(parseValue());
                ws();
                if (json[i] === ',') {
                    i++;
                    continue;
                }
                if (json[i] === ']') {
                    i++;
                    return list;
                }
                fail();
            }
        }
        if (ch === '"') return parseString();
        const m = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(json.slice(i));
        if (!m) fail();
        i += m![0].length;
        return JSON.parse(m![0]) as LangValue;
    };
    const value = parseValue();
    ws();
    if (i !== json.length) fail();
    if (!Array.isArray(value)) throw new SyntaxError('Expected an object or array');
    return isEntries(value) || (value as unknown[]).length === 0 ? (value as LangEntries) : markEntries((value as LangValue[]).map((v, idx) => [String(idx), v]));
}

/** The files that aren't written the way `sort` would write them (lang/<file> paths). */
export function langUnsorted(root: string): string[] {
    return langFiles(root).filter((file) => {
        const contents = fs.readFileSync(file, 'utf8');
        return contents !== langEncode(langSorted(langDecode(contents)));
    });
}
