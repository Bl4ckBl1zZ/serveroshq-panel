/**
 * One-shot scaffold for src/server/models/<Name>.ts from the parity manifest.
 *
 *   npx tsx port/scripts/gen-models.ts            # writes files that don't exist yet
 *   npx tsx port/scripts/gen-models.ts --force    # overwrites (loses hand-ported code!)
 *   npx tsx port/scripts/gen-models.ts --check    # only prints the report
 *   npx tsx port/scripts/gen-models.ts --stubs    # rewrites port/stubs/models.md (what isn't ported)
 *
 * Inputs:
 *   - port/manifest/models.json   static config and relations (with their keys)
 *   - port/manifest/schema.sql    the columns and their nullability
 *   - app/Models/*.php            @property docblocks (types), constants, relation modifiers
 *
 * The scaffold has the attribute interface, static config, constants and relations.
 * Scopes, accessors, hooks and methods are ported by hand on top of it, so once a
 * file exists the generator leaves it alone.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '..', '..');
/** The last Laravel commit's tree (port/oracle/tree.sh): the PHP model files the manifest points at. */
const laravel = execFileSync(path.join(repo, 'port/oracle/tree.sh'), { encoding: 'utf8' }).trim();
const outDir = path.join(repo, 'src', 'server', 'models');
const force = process.argv.includes('--force');
const checkOnly = process.argv.includes('--check');

interface Relation {
    name: string;
    type: string;
    declared_in: string;
    related: string;
    foreignKeyName?: string;
    ownerKeyName?: string | null;
    localKeyName?: string;
    morphType?: string;
    table?: string;
    qualifiedForeignPivotKeyName?: string;
    qualifiedRelatedPivotKeyName?: string;
}
interface ManifestModel {
    class: string;
    file: string;
    table: string;
    primaryKey: string;
    keyType: string;
    incrementing: boolean;
    timestamps: boolean;
    fillable: string[];
    guarded: string[];
    hidden: string[];
    appends: string[];
    with: string[];
    casts: Record<string, string>;
    lifecycle_hooks: string[];
    traits: string[];
    relations: Relation[];
}

const models = JSON.parse(fs.readFileSync(path.join(repo, 'port/manifest/models.json'), 'utf8')) as ManifestModel[];
const basename = (cls: string) => cls.split('\\').pop()!;
const appModels = new Set(models.map((m) => m.class));
/** Related classes outside App\Models that have a model here. */
const extraModels: Record<string, string> = {
    'Laravel\\Passkeys\\Passkey': 'Passkey',
    'Illuminate\\Notifications\\DatabaseNotification': 'DatabaseNotification',
};
const ENUMS = new Set(['Plan', 'BillingInterval', 'WorkspaceRole', 'MachineEnvironment', 'WorkspacePermission', 'Feature', 'Limit', 'Currency']);

// ------------------------------------------------------------------ schema.sql

interface Column {
    name: string;
    sqlType: string;
    nullable: boolean;
    default: string | null;
}
function parseSchema(): Map<string, Column[]> {
    const sql = fs.readFileSync(path.join(repo, 'port/manifest/schema.sql'), 'utf8');
    const tables = new Map<string, Column[]>();
    for (const line of sql.split('\n')) {
        const m = /^CREATE TABLE IF NOT EXISTS "(\w+)" \((.*)\);$/.exec(line);
        if (!m) continue;
        const cols: Column[] = [];
        for (const part of splitTopLevel(m[2], ',')) {
            const c = /^\s*"(\w+)" (\w+(?:\(\d+(?:,\d+)?\))?)(.*)$/.exec(part);
            if (!c) continue;
            const rest = c[3];
            const isPk = /primary key/.test(rest);
            const def = /default ('(?:[^']|'')*'|\S+)/.exec(rest);
            cols.push({ name: c[1], sqlType: c[2].toLowerCase(), nullable: !/not null/.test(rest) && !isPk, default: def ? def[1] : null });
        }
        tables.set(m[1], cols);
    }
    return tables;
}

function splitTopLevel(s: string, sep: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let quote: string | null = null;
    let cur = '';
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (quote) {
            cur += ch;
            if (ch === '\\' && i + 1 < s.length) {
                cur += s[++i];
                continue;
            }
            if (ch === quote) quote = null;
            continue;
        }
        if (ch === "'" || ch === '"') quote = ch;
        if (ch === '(' || ch === '[' || ch === '<' || ch === '{') depth++;
        if (ch === ')' || ch === ']' || ch === '>' || ch === '}') depth--;
        if (s.startsWith(sep, i) && depth === 0) {
            out.push(cur);
            cur = '';
            i += sep.length - 1;
            continue;
        }
        cur += ch;
    }
    if (cur.trim() !== '') out.push(cur);
    return out;
}

// ------------------------------------------------------------------ PHPStan types -> TS

/** Converts a PHPStan type to TS. `imports` collects enum / support types used. */
function phpTypeToTs(type: string, imports: Set<string>): string {
    type = type.trim();
    if (type.startsWith('?')) return union([phpTypeToTs(type.slice(1), imports), 'null']);
    const parts = splitTopLevel(type, '|');
    if (parts.length > 1) return union(parts.map((p) => phpTypeToTs(p, imports)));
    const t = type.replace(/^\\/, '');
    const generic = /^([\w-]+)<(.*)>$/s.exec(t);
    if (generic) {
        const [, base, inner] = generic;
        const args = splitTopLevel(inner, ',').map((a) => a.trim());
        if (base === 'list' || base === 'non-empty-list') return arrayOf(phpTypeToTs(args[0], imports));
        if (base === 'array' || base === 'non-empty-array') {
            if (args.length === 1) return arrayOf(phpTypeToTs(args[0], imports));
            const key = args[0];
            const value = phpTypeToTs(args[1], imports);
            if (key === 'int') return arrayOf(value);
            return `Record<string, ${value}>`;
        }
        if (base === 'Collection') return arrayOf(phpTypeToTs(args[args.length - 1], imports));
        return 'unknown';
    }
    const shape = /^array\{(.*)\}$/s.exec(t);
    if (shape) {
        const fields = splitTopLevel(shape[1], ',').map((f) => {
            const fm = /^\s*'?([\w-]+)'?(\?)?\s*:\s*(.*)$/s.exec(f);
            if (!fm) return null;
            const key = /^[a-zA-Z_]\w*$/.test(fm[1]) ? fm[1] : `'${fm[1]}'`;
            return `${key}${fm[2] ?? ''}: ${phpTypeToTs(fm[3], imports)}`;
        });
        if (fields.some((f) => f === null)) return 'Record<string, unknown>';
        return `{ ${fields.join('; ')} }`;
    }
    if (/^'.*'$/.test(t)) return t;
    if (/^-?\d+$/.test(t)) return t;
    switch (t) {
        case 'int':
        case 'integer':
        case 'positive-int':
        case 'non-negative-int':
        case 'float':
        case 'double':
            return 'number';
        case 'string':
        case 'non-empty-string':
        case 'numeric-string':
        case 'class-string':
            return 'string';
        case 'bool':
        case 'boolean':
            return 'boolean';
        case 'true':
            return 'true';
        case 'false':
            return 'false';
        case 'null':
            return 'null';
        case 'mixed':
            return 'unknown';
        case 'array':
            return 'Record<string, unknown>';
        case 'CarbonImmutable':
        case 'Carbon':
        case 'CarbonInterface':
        case 'Carbon\\CarbonImmutable':
        case 'Illuminate\\Support\\Carbon':
        case 'DateTimeInterface':
            imports.add('Carbon');
            return 'Carbon';
    }
    const cls = t.split('\\').pop()!;
    if (ENUMS.has(cls)) {
        imports.add(`enum:${cls}`);
        return cls;
    }
    return 'unknown';
}

function arrayOf(inner: string): string {
    return splitTopLevel(inner, '|').length > 1 ? `(${inner})[]` : `${inner}[]`;
}

function union(parts: string[]): string {
    const flat = [...new Set(parts.flatMap((p) => splitTopLevel(p, '|').map((x) => x.trim())))];
    if (flat.includes('unknown')) return 'unknown';
    return flat.join(' | ');
}

// ------------------------------------------------------------------ PHP source

interface PropDoc {
    type: string;
    comment: string;
    readonly: boolean;
}
function parseDocProps(src: string): Map<string, PropDoc> {
    const out = new Map<string, PropDoc>();
    const classIdx = src.search(/^(?:final\s+|abstract\s+)?class\s+\w+/m);
    const head = classIdx > 0 ? src.slice(0, classIdx) : src;
    for (const line of head.split('\n')) {
        const m = /@property(-read)?\s+(.+?)\s+\$(\w+)\s*(.*)$/.exec(line);
        if (!m) continue;
        out.set(m[3], { type: m[2], comment: m[4].trim(), readonly: !!m[1] });
    }
    return out;
}

function classDocDescription(src: string): string[] {
    const classIdx = src.search(/^(?:#\[.*\]\s*\n)*(?:final\s+|abstract\s+)?class\s+\w+/m);
    const head = classIdx > 0 ? src.slice(0, classIdx) : '';
    const m = /\/\*\*([\s\S]*?)\*\/\s*(?:#\[[^\n]*\]\s*)*$/.exec(head.trimEnd());
    if (!m) return [];
    const lines = m[1]
        .split('\n')
        .map((l) => l.replace(/^\s*\* ?/, ''))
        .filter((l) => !l.startsWith('@'));
    while (lines.length && lines[0].trim() === '') lines.shift();
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    return lines;
}

interface PhpConst {
    name: string;
    visibility: string;
    expr: string;
    comment: string | null;
}
function parseConsts(src: string): PhpConst[] {
    const out: PhpConst[] = [];
    const re = /(\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*|(?:\/\/[^\n]*\n\s*)+)?(public|protected|private)?\s*const\s+(?:[\w\\|?]+\s+)?(\w+)\s*=\s*/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
        // only class-level consts (4 spaces of indent)
        const lineStart = src.lastIndexOf('\n', m.index + (m[1]?.length ?? 0)) + 1;
        const indent = /^\s*/.exec(src.slice(lineStart))![0];
        if (indent.replace(/\t/g, '    ').length > 4) continue;
        let i = re.lastIndex;
        let depth = 0;
        let quote: string | null = null;
        for (; i < src.length; i++) {
            const ch = src[i];
            if (quote) {
                if (ch === '\\') i++;
                else if (ch === quote) quote = null;
                continue;
            }
            if (ch === "'" || ch === '"') quote = ch;
            else if (ch === '[' || ch === '(') depth++;
            else if (ch === ']' || ch === ')') depth--;
            else if (ch === ';' && depth === 0) break;
        }
        const comment = m[1]
            ? m[1]
                  .replace(/\/\*\*|\*\/|^\s*\*\s?|^\s*\/\/\s?/gm, '')
                  .split('\n')
                  .map((l) => l.trim())
                  .filter(Boolean)
                  .join(' ')
            : null;
        out.push({ name: m[3], visibility: m[2] ?? 'public', expr: src.slice(re.lastIndex, i).trim(), comment });
        re.lastIndex = i;
    }
    return out;
}

/** PHP literal -> JS literal. Returns null when the expression isn't a plain literal. */
function phpLiteralToJs(expr: string, self: string, imports: Set<string>): string | null {
    let i = 0;
    const s = expr.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '');
    const ws = () => {
        while (i < s.length && /\s/.test(s[i])) i++;
    };
    const value = (): string | null => {
        ws();
        if (s[i] === '[') {
            i++;
            const items: { key: string | null; value: string }[] = [];
            for (;;) {
                ws();
                if (s[i] === ']') {
                    i++;
                    break;
                }
                const first = value();
                if (first === null) return null;
                ws();
                if (s.startsWith('=>', i)) {
                    i += 2;
                    const v = value();
                    if (v === null) return null;
                    items.push({ key: first, value: v });
                } else items.push({ key: null, value: first });
                ws();
                if (s[i] === ',') i++;
                else if (s[i] !== ']') return null;
            }
            if (items.length && items.every((x) => x.key !== null)) {
                return `{ ${items.map((x) => `${objectKey(x.key!)}: ${x.value}`).join(', ')} }`;
            }
            if (items.some((x) => x.key !== null)) return null;
            return `[${items.map((x) => x.value).join(', ')}]`;
        }
        const str = /^'((?:[^'\\]|\\.)*)'/.exec(s.slice(i));
        if (str) {
            i += str[0].length;
            // PHP single quotes: only \\ and \' are escapes; everything else is literal.
            const text = str[1].replace(/\\([\\'])/g, '$1');
            return `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
        }
        const dq = /^"((?:[^"\\$]|\\.)*)"/.exec(s.slice(i));
        if (dq) {
            i += dq[0].length;
            return JSON.stringify(JSON.parse(`"${dq[1].replace(/\\\$/g, '$')}"`));
        }
        const num = /^-?[\d_]+(?:\.[\d_]+)?(?:\s*[*+\-/]\s*-?[\d_]+(?:\.[\d_]+)?)*/.exec(s.slice(i));
        if (num) {
            i += num[0].length;
            return num[0];
        }
        const word = /^(true|false|null)\b/i.exec(s.slice(i));
        if (word) {
            i += word[0].length;
            return word[1].toLowerCase();
        }
        const cc = /^(self|static|[A-Z]\w*)::([A-Za-z_]\w*)/.exec(s.slice(i));
        if (cc) {
            i += cc[0].length;
            if (cc[2] === 'class') {
                if (cc[1] === 'self' || cc[1] === 'static') return `'App\\\\Models\\\\${self}'`;
                return null;
            }
            if (cc[1] === 'self' || cc[1] === 'static') return `${self}.${cc[2]}`;
            if (ENUMS.has(cc[1])) {
                imports.add(`enum:${cc[1]}`);
                return `${cc[1]}.${cc[2]}`;
            }
            return null;
        }
        return null;
    };
    const v = value();
    ws();
    return v !== null && i >= s.length ? v : null;
}

function objectKey(k: string): string {
    const m = /^'([a-zA-Z_$][\w$]*)'$/.exec(k);
    if (m) return m[1];
    if (/^-?\d+$/.test(k)) return k;
    if (/^'.*'$/.test(k)) return k;
    return `[${k}]`;
}

/** The chain after the base relation call, e.g. `->orderBy('id')` -> `.orderBy('id')`. */
function relationModifiers(src: string, rel: Relation): { chain: string; raw: string } | null {
    const [file, lineStr] = rel.declared_in.split(':');
    const lines = fs.readFileSync(path.join(laravel, file), 'utf8').split('\n');
    let body = '';
    for (let i = Number(lineStr) - 1; i < lines.length; i++) {
        body += lines[i].trim() + ' ';
        if (lines[i].trim() === '}') break;
    }
    const ret = /return \$this->(\w+)\((.*?)\)((?:\s*->\s*\w+\([^;]*?\))*)\s*;/.exec(body);
    if (!ret) return null;
    const chain = ret[3].trim();
    if (!chain) return { chain: '', raw: '' };
    const calls = [...chain.matchAll(/->\s*(\w+)\(([^()]*(?:\([^()]*\))?[^()]*)\)/g)];
    const js: string[] = [];
    for (const [, method, args] of calls) {
        const parts = args.trim() === '' ? [] : splitTopLevel(args, ',');
        const conv = parts.map((p) => {
            const t = p.trim();
            const cls = /^(\w+)::class$/.exec(t);
            if (cls) return cls[1];
            return phpLiteralToJs(t, '', new Set()) ?? null;
        });
        if (conv.some((c) => c === null)) return { chain: '', raw: chain };
        js.push(`.${method}(${conv.join(', ')})`);
    }
    return { chain: js.join(''), raw: chain };
}

// ------------------------------------------------------------------ generation

const MODEL_MEMBERS = new Set([
    // instance fields and accessors of orm/Model
    'attributes', 'original', 'changes', 'relations', 'exists', 'wasRecentlyCreated', 'instanceHidden', 'instanceVisible', 'instanceAppends', 'decryptCache', 'cls', 'constructor',
    // Model.prototype methods
    ...Object.getOwnPropertyNames(class {}.prototype),
    'getTable', 'getKeyName', 'getKey', 'getRouteKeyName', 'getRouteKey', 'getMorphClass', 'is', 'isNot', 'getCasts', 'hasCast', 'getAttribute', 'attr', 'getRawAttribute', 'getAttributes', 'setAttribute', 'setRawAttributes', 'isFillable', 'totallyGuarded', 'fill', 'forceFill', 'syncOriginal', 'syncChanges', 'getOriginal', 'getRawOriginal', 'getDirty', 'isDirty', 'isClean', 'wasChanged', 'getChanges', 'freshTimestamp', 'updateTimestamps', 'newUniqueId', 'save', 'saveQuietly', 'saveOrFail', 'performInsert', 'performUpdate', 'update', 'updateQuietly', 'forceUpdate', 'delete', 'deleteQuietly', 'touch', 'increment', 'decrement', 'incrementOrDecrement', 'refresh', 'fresh', 'replicate', 'getRelation', 'setRelation', 'unsetRelation', 'relationLoaded', 'load', 'loadMissing', 'related', 'guessForeignKey', 'belongsTo', 'hasMany', 'hasOne', 'belongsToMany', 'morphMany', 'morphOne', 'morphTo', 'morphToMany', 'morphedByMany', 'makeHidden', 'makeVisible', 'setHidden', 'setVisible', 'append', 'setAppends', 'getHidden', 'getVisible', 'isSerializable', 'attributesToArray', 'relationsToArray', 'toArray', 'toJSON', 'only', 'fireModelEvent',
    // the Proxy never resolves these as attributes
    'then',
]);

const schema = parseSchema();
const report: string[] = [];

function relatedName(cls: string): string {
    if (appModels.has(cls)) return basename(cls);
    if (extraModels[cls]) return extraModels[cls];
    throw new Error(`No model for related class ${cls}`);
}

function relationCode(m: ManifestModel, r: Relation, src: string, relImports: Set<string>): string[] {
    const R = relatedName(r.related);
    const q = (v: string | null | undefined) => (v === null || v === undefined ? 'undefined' : `'${v}'`);
    let call: string;
    let type: string;
    switch (r.type) {
        case 'BelongsTo':
            call = `this.belongsTo(${R}, ${q(r.foreignKeyName)}, ${q(r.ownerKeyName)})`;
            type = `BelongsTo<${R}>`;
            break;
        case 'HasMany':
            call = `this.hasMany(${R}, ${q(r.foreignKeyName)}, ${q(r.localKeyName)})`;
            type = `HasMany<${R}>`;
            break;
        case 'HasOne':
            call = `this.hasOne(${R}, ${q(r.foreignKeyName)}, ${q(r.localKeyName)})`;
            type = `HasOne<${R}>`;
            break;
        case 'MorphMany': {
            const name = r.morphType!.replace(/_type$/, '');
            call = `this.morphMany(${R}, '${name}', ${q(r.morphType)}, ${q(r.foreignKeyName)}, ${q(r.localKeyName)})`;
            type = `MorphMany<${R}>`;
            break;
        }
        case 'MorphTo': {
            const name = r.morphType!.replace(/_type$/, '');
            call = `this.morphTo('${name}', ${q(r.morphType)}, ${q(r.foreignKeyName)}${r.ownerKeyName ? `, '${r.ownerKeyName}'` : ''})`;
            type = 'MorphTo';
            break;
        }
        case 'MorphToMany': {
            const name = r.morphType!.replace(/_type$/, '');
            const fpk = r.qualifiedForeignPivotKeyName!.split('.').pop()!;
            const rpk = r.qualifiedRelatedPivotKeyName!.split('.').pop()!;
            const inverse = fpk !== `${name}_id`;
            call = `this.${inverse ? 'morphedByMany' : 'morphToMany'}(${R}, '${name}', '${r.table}', '${fpk}', '${rpk}')`;
            type = `MorphToMany<${R}>`;
            break;
        }
        case 'BelongsToMany': {
            const fpk = r.qualifiedForeignPivotKeyName!.split('.').pop()!;
            const rpk = r.qualifiedRelatedPivotKeyName!.split('.').pop()!;
            call = `this.belongsToMany(${R}, '${r.table}', '${fpk}', '${rpk}')`;
            type = `BelongsToMany<${R}>`;
            break;
        }
        default:
            throw new Error(`Unknown relation type ${r.type}`);
    }
    relImports.add(type.replace(/<.*$/, ''));
    let modifiers = '';
    if (!r.declared_in.startsWith('vendor/')) {
        const mod = relationModifiers(src, r);
        if (mod === null) report.push(`${basename(m.class)}.${r.name}: relation body not a plain return; check by hand`);
        else if (mod.raw && !mod.chain) report.push(`${basename(m.class)}.${r.name}: modifiers not converted: ${mod.raw}`);
        else modifiers = mod.chain;
        for (const used of modifiers.matchAll(/\.using\((\w+)\)/g)) relImports.add(`model:${used[1]}`);
    }
    return [`    ${r.name}(): ${type} {`, `        return ${call}${modifiers};`, '    }'];
}

function generate(m: ManifestModel): string {
    const name = basename(m.class);
    const phpFile = m.file.split(':')[0];
    const src = fs.readFileSync(path.join(laravel, phpFile), 'utf8');
    const docs = parseDocProps(src);
    const columns = schema.get(m.table);
    if (!columns) throw new Error(`No table ${m.table} for ${m.class}`);
    const typeImports = new Set<string>();
    const relImports = new Set<string>();
    const relationNames = new Set(m.relations.map((r) => r.name));

    // ---- casts the ORM doesn't add by itself
    const casts: [string, string][] = [];
    const valueImports = new Set<string>();
    for (const [col, cast] of Object.entries(m.casts)) {
        if (col === m.primaryKey && cast === 'int' && m.incrementing) continue;
        if (cast.startsWith('App\\Enums\\')) {
            const e = basename(cast);
            valueImports.add(`enum:${e}`);
            casts.push([col, `enumCast(${e})`]);
        } else if (cast.startsWith('App\\Casts\\')) {
            const c = basename(cast);
            valueImports.add(`cast:${c}`);
            casts.push([col, c]);
        } else {
            casts.push([col, `'${cast}'`]);
        }
    }
    const castOf = (col: string) => m.casts[col];

    // ---- constants
    const consts = parseConsts(src);
    const constLines: string[] = [];
    let updatedAtNull = false;
    let createdAtNull = false;
    for (const c of consts) {
        if (c.name === 'UPDATED_AT' && c.expr === 'null') {
            updatedAtNull = true;
            continue;
        }
        if (c.name === 'CREATED_AT' && c.expr === 'null') {
            createdAtNull = true;
            continue;
        }
        const js = phpLiteralToJs(c.expr, name, valueImports);
        if (c.comment) constLines.push(`    /** ${c.comment} */`);
        if (js === null) {
            constLines.push(`    // UNCONVERTED PHP const ${c.name} = ${c.expr.replace(/\s+/g, ' ')};`);
            report.push(`${name}::${c.name}: const not converted`);
        } else {
            const vis = c.visibility === 'public' ? '' : `${c.visibility} `;
            constLines.push(`    ${vis}static readonly ${c.name} = ${js}${/^[[{]/.test(js) ? ' as const' : ''};`);
        }
    }

    // ---- attribute interface
    const attrLines: string[] = [];
    const skipped: string[] = [];
    const seen = new Set<string>();
    const addAttr = (col: string, tsType: string, comment: string | null, optional = false) => {
        if (MODEL_MEMBERS.has(col) || relationNames.has(col)) {
            skipped.push(col);
            return;
        }
        if (comment) attrLines.push(`    /** ${comment.replace(/\*\//g, '*\\/')} */`);
        attrLines.push(`    ${col}${optional ? '?' : ''}: ${tsType};`);
    };
    for (const col of columns) {
        seen.add(col.name);
        const doc = docs.get(col.name);
        const cast = castOf(col.name);
        const isTimestamp = m.timestamps && (col.name === 'created_at' || col.name === 'updated_at');
        const nullable = col.nullable;
        let base: string;
        const docType = doc ? phpTypeToTs(doc.type, typeImports) : null;
        const docBase = docType ? union(splitTopLevel(docType, '|').map((x) => x.trim()).filter((x) => x !== 'null')) : null;
        if (cast && /^(datetime|immutable_datetime|date|immutable_date)/.test(cast)) {
            typeImports.add('Carbon');
            base = 'Carbon';
        } else if (isTimestamp && !(col.name === 'created_at' ? createdAtNull : updatedAtNull)) {
            typeImports.add('Carbon');
            base = 'Carbon';
        } else if (cast === 'boolean') base = 'boolean';
        else if (cast === 'int' || cast === 'integer' || cast === 'float') base = 'number';
        else if (cast === 'encrypted' || cast === 'hashed') base = 'string';
        else if (cast === 'array' || cast === 'encrypted:array') base = docBase && docBase !== 'unknown' && !/^(string|number|boolean)$/.test(docBase) ? docBase : 'Record<string, unknown>';
        else if (cast?.startsWith('App\\Enums\\')) {
            const e = basename(cast);
            typeImports.add(`enum:${e}`);
            base = e;
        } else if (cast === 'App\\Casts\\WorkflowGraph') {
            base = 'Record<string, unknown>';
        } else if (col.sqlType === 'integer' || col.sqlType === 'float') base = col.name === m.primaryKey && m.keyType === 'string' ? 'string' : 'number';
        else if (col.sqlType.startsWith('tinyint')) base = 'number | boolean';
        else if (col.sqlType === 'numeric') base = 'string';
        else if (col.sqlType === 'datetime' || col.sqlType === 'date') base = 'string';
        else base = docBase && /^('[^']*'(\s*\|\s*'[^']*')*|string)$/.test(docBase) ? docBase : 'string';
        if (col.name === m.primaryKey && m.keyType === 'string') base = 'string';
        const type = nullable || (isTimestamp && base === 'Carbon') ? `${base} | null` : base;
        addAttr(col.name, type, doc?.comment || null);
    }
    // casts for columns an extension's migration adds
    for (const col of Object.keys(m.casts)) {
        if (seen.has(col)) continue;
        seen.add(col);
        const cast = m.casts[col];
        let base = 'unknown';
        if (/datetime|date/.test(cast)) {
            typeImports.add('Carbon');
            base = 'Carbon';
        } else if (cast === 'boolean') base = 'boolean';
        addAttr(col, `${base} | null`, 'column added by an extension package migration (not in this repo\'s schema)', true);
    }
    const extraDocs = [...docs.entries()].filter(([k, d]) => !seen.has(k) && !relationNames.has(k) && !(d.readonly && /^[A-Z]/.test(d.type.replace(/^\??\\?/, ''))));
    for (const [k, d] of extraDocs) report.push(`${name}: @property${d.readonly ? '-read' : ''} ${d.type} $${k} is not a column (accessor/withCount?)`);
    if (skipped.length) report.push(`${name}: columns shadowed by members, read with attr(): ${skipped.join(', ')}`);

    // ---- relations
    const relLines: string[] = [];
    for (const r of m.relations) {
        relLines.push('', ...relationCode(m, r, src, relImports));
    }

    // ---- imports
    const imports: string[] = [];
    if (typeImports.has('Carbon')) imports.push("import type { Carbon } from '@/server/laravel/carbon';");
    imports.push("import { Model } from '@/server/orm/Model';");
    if (valueImports.size && [...valueImports].some((v) => v.startsWith('enum:')) && casts.some(([, c]) => c.startsWith('enumCast'))) imports.push("import { enumCast } from '@/server/orm/casts';");
    const relTypes = [...relImports].filter((r) => !r.startsWith('model:')).sort();
    if (relTypes.length) imports.push(`import type { ${relTypes.join(', ')} } from '@/server/orm/relations';`);
    const enumValues = new Set([...valueImports].filter((v) => v.startsWith('enum:')).map((v) => v.slice(5)));
    const enumTypes = new Set([...typeImports].filter((v) => v.startsWith('enum:')).map((v) => v.slice(5)));
    for (const e of [...new Set([...enumValues, ...enumTypes])].sort()) {
        imports.push(enumValues.has(e) ? `import { ${e} } from '@/server/enums/${e}';` : `import type { ${e} } from '@/server/enums/${e}';`);
    }
    for (const v of valueImports) if (v.startsWith('cast:')) imports.push(`import { ${v.slice(5)} } from '@/server/casts/${v.slice(5)}';`);
    const relatedModels = new Set<string>();
    for (const r of m.relations) relatedModels.add(relatedName(r.related));
    for (const r of relImports) if (r.startsWith('model:')) relatedModels.add(r.slice(6));
    relatedModels.delete(name);
    for (const r of [...relatedModels].sort()) imports.push(`import { ${r} } from './${r}';`);

    // ---- static config
    const cfg: string[] = [];
    const list = (xs: string[]) => `[${xs.map((x) => `'${x}'`).join(', ')}]`;
    cfg.push(`    static override table = '${m.table}';`);
    cfg.push(`    static override phpClass = '${m.class.replace(/\\/g, '\\\\')}';`);
    if (m.primaryKey !== 'id') cfg.push(`    static override primaryKey = '${m.primaryKey}';`);
    if (m.keyType !== 'int') cfg.push(`    static override keyType = '${m.keyType === 'string' ? 'string' : 'int'}' as const;`);
    if (!m.incrementing) cfg.push('    static override incrementing = false;');
    if (!m.timestamps) cfg.push('    static override timestamps = false;');
    if (createdAtNull) cfg.push('    static override CREATED_AT = null;');
    if (updatedAtNull) cfg.push('    static override UPDATED_AT = null;');
    if (m.fillable.length) cfg.push(`    static override fillable = ${list(m.fillable)};`);
    if (!(m.guarded.length === 1 && m.guarded[0] === '*')) cfg.push(`    static override guarded = ${list(m.guarded)};`);
    if (m.hidden.length) cfg.push(`    static override hidden = ${list(m.hidden)};`);
    if (m.appends.length) cfg.push(`    static override appends = ${list(m.appends)};`);
    if (m.with.length) cfg.push(`    static override defaultWith = ${list(m.with)};`);
    if (casts.length) {
        cfg.push('    static override casts = {');
        for (const [k, v] of casts) cfg.push(`        ${k}: ${v},`);
        cfg.push('    } as const;');
    }

    // ---- header
    const desc = classDocDescription(src);
    const header = ['/**', ` * ${m.class} (${phpFile}), table \`${m.table}\`.`];
    if (desc.length) header.push(' *', ...desc.map((l) => (l ? ` * ${l}` : ' *')));
    if (skipped.length) header.push(' *', ` * Columns read with \`attr('…')\` because a model member has the same name: ${skipped.map((s) => `\`${s}\``).join(', ')}.`);
    header.push(' */');

    const out = [
        ...header,
        ...imports,
        '',
        `export interface ${name}Attributes {`,
        ...attrLines,
        '}',
        '',
        '// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type',
        `export interface ${name} extends ${name}Attributes {}`,
        '// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging',
        `export class ${name} extends Model {`,
        ...cfg,
        ...(constLines.length ? ['', ...constLines] : []),
        ...relLines,
        '}',
        '',
    ];
    return out.join('\n');
}

// ------------------------------------------------------------------ --stubs: port/stubs/models.md

/** The part of port/stubs/models.md no script can find. */
const MANUAL_STUBS = `## Not ported, or ported with a difference (hand-written)

- \`app/Enums/Plan.php\` Plan::toPageProps() is ported (async, by mcp-api). summary() and features() take the translator (\`__()\`) as an optional \`t\` argument.
- \`app/Support/Edition.php\` Edition::withoutBilling() is ported but async (Extensions is imported lazily), so WorkspaceRole::description()/toPageProps(), WorkspacePermission::offered() and Workspace::canGrant() take it as a \`withoutBilling\` argument.
- \`app/Models/Workspace.php:107\` casts(): the \`...app(Extensions::class)->modelCasts(self::class)\` spread is \`Workspace.getCasts()\` (package casts first, the model's own win).
- \`app/Exceptions/MachineLimitReached.php\` selfHostedMessage(): needs the translator; \`for()\` is ported (next/src/server/models/exceptions.ts).
- \`app/Models/Membership.php\` (a Pivot): a pivot read through a relation has no \`id\`, and saving it does not use the pivot keys like Laravel's Pivot::save(). Use \`relation.updateExistingPivot()\`.
- \`app/Models/Integration.php\` provider() is \`integrationProvider()\`, because \`integration.provider\` is the column.
- \`vendor/laravel/framework\` traits of User live outside the model: Notifiable is \`notify(user, notification)\` (notifications/), sendPasswordResetNotification is in auth/passwords/PasswordBroker.ts, sendEmailVerificationNotification in notifications/auth.ts, twoFactorQrCodeSvg/Url in the Fortify TwoFactorQrCodeController. hasVerifiedEmail, markEmailAsVerified, hasEnabledTwoFactorAuthentication, recoveryCodes, replaceRecoveryCode and the passkey user handle are ported.
- \`Illuminate\Notifications\DatabaseNotification\`: a model only so User::notifications() resolves; the app has no \`notifications\` table.
- Columns added by extension migrations (not in this repo's schema) are typed as optional: User \`changelog_seen_at\`, Workspace \`require_sso\`, \`cloud_credit_used_at\`, \`scim_default_role\`, \`scim_default_custom_role_id\`.
- Factories: \`recycle()\` is not ported (no PHP test uses it).

Seams other ports bind (container keys, see \`next/src/server/models/seams.ts\`); until bound the defaults apply:

- \`customDomains.dashboardHostFor\`: CustomDomains::dashboardHostFor($slug) for Workspace::url()/host(). Bound by \`support/Domains/CustomDomains.ts\` when it loads (HTTP middleware imports it); code that never loads it, like a console command, gets the default (no custom dashboard hosts).
- \`trialCards\`: the TrialCards extension (default NoTrialCards).
- \`entitlements\`: an extension's Entitlements (default PlanEntitlements on cloud, SelfHostedEntitlements self-hosted).`;

const TRAIT_FILES: Record<string, string> = {
    HasTags: 'app/Models/Concerns/HasTags.php',
    HasStatusBranding: 'app/Models/Concerns/HasStatusBranding.php',
    CreditsWhoStartedIt: 'app/Models/Concerns/CreditsWhoStartedIt.php',
};

interface PhpMethod {
    name: string;
    isStatic: boolean;
    file: string;
    line: number;
    body: string;
}

/** Public methods of a PHP class body (and protected `scopeX`), with their bodies. */
function phpMethods(file: string): PhpMethod[] {
    const src = fs.readFileSync(path.join(laravel, file), 'utf8');
    const lines = src.split('\n');
    const out: PhpMethod[] = [];
    lines.forEach((line, i) => {
        const m = /^ {4}(public|protected|private)?\s*(static\s+)?function\s+(\w+)\s*\(/.exec(line);
        if (!m) return;
        const visibility = m[1] ?? 'public';
        if (visibility === 'private' || (visibility === 'protected' && !m[3].startsWith('scope'))) return;
        let body = '';
        for (let j = i; j < lines.length; j++) {
            body += lines[j] + '\n';
            if (j > i && lines[j] === '    }') break;
        }
        out.push({ name: m[3], isStatic: !!m[2], file, line: i + 1, body });
    });
    return out;
}

/** What a PHP method body calls that has no port yet (classes outside App\Models/App\Enums, helpers). */
function blockers(body: string): string[] {
    const found = new Set<string>();
    const ported = new Set([...models.map((m) => basename(m.class)), ...ENUMS, 'self', 'static', 'parent', 'Str', 'Arr', 'Carbon', 'CarbonImmutable', 'DB', 'Hash', 'Crypt', 'Cache', 'Storage', 'Builder', 'Model', 'Collection', 'Attribute']);
    for (const m of body.matchAll(/\b([A-Z]\w+)::/g)) if (!ported.has(m[1])) found.add(m[1]);
    for (const m of body.matchAll(/app\(([A-Z]\w+)::class\)/g)) found.add(m[1]);
    for (const m of body.matchAll(/new ([A-Z]\w+)\b/g)) if (!ported.has(m[1]) && !/Exception$/.test(m[1])) found.add(m[1]);
    if (/\broute\(/.test(body)) found.add('route()');
    if (/(^|[^>\w:$])url\(/.test(body) || /URL::/.test(body)) found.add('URL');
    if (/\bview\(/.test(body)) found.add('view()');
    if (/\bdispatch\(|::dispatch\(/.test(body)) found.add('jobs');
    if (/->notify\(|Notification::/.test(body)) found.add('notifications');
    if (/\brequest\(\)|Request \$/.test(body)) found.add('Request');
    return [...found];
}

function tsHasMethod(ts: string, name: string): boolean {
    return new RegExp(`^ {4}(?:(?:static|async|protected|private|override|readonly)\\s+)*${name}\\s*[(<=]`, 'm').test(ts);
}

function writeStubs(): void {
    const items: string[] = [];
    let count = 0;
    for (const m of [...models].sort((a, b) => basename(a.class).localeCompare(basename(b.class)))) {
        const name = basename(m.class);
        const phpFile = m.file.split(':')[0];
        const ts = fs.readFileSync(path.join(outDir, `${name}.ts`), 'utf8');
        const relationNames = new Set(m.relations.map((r) => r.name));
        const traits = m.traits.filter((t) => TRAIT_FILES[t]);
        const methods = [...phpMethods(phpFile), ...[...new Set(traits)].flatMap((t) => phpMethods(TRAIT_FILES[t]))];
        const missing: string[] = [];
        for (const method of methods) {
            if (relationNames.has(method.name) || ['casts', 'booted', 'boot', 'newFactory'].includes(method.name) || method.name.startsWith('boot')) continue;
            if (method.name === 'getRouteKeyName' && /static override routeKeyName = /.test(ts)) continue;
            const scope = /^scope([A-Z]\w*)$/.exec(method.name);
            // Methods ported under another name (the PHP name clashes with a column): see MANUAL_STUBS.
            const renamed: Record<string, string> = { 'Integration.provider': 'integrationProvider' };
            const tsName = scope ? scope[1][0].toLowerCase() + scope[1].slice(1) : (renamed[`${name}.${method.name}`] ?? method.name);
            if (scope ? new RegExp(`static override scopes[\\s\\S]*?\\b${tsName}\\s*:`).test(ts) : tsHasMethod(ts, tsName)) continue;
            const why = blockers(method.body);
            const label = scope ? `scope ${tsName} (${method.name})` : `${method.isStatic ? '::' : '->'}${method.name}()`;
            missing.push(`- \`${method.file}:${method.line}\` ${name}${label.startsWith('scope') ? ' ' : ''}${label}: ${why.length ? `needs ${why.join(', ')} (not ported yet)` : 'domain logic (or calls to other unported methods), left for the domain port'}`);
        }
        if (missing.length) {
            items.push(`### ${name}`, '', ...missing, '');
            count += missing.length;
        }
    }
    const hooks: string[] = [];
    const hookDir = path.join(outDir, 'hooks');
    for (const f of fs.readdirSync(hookDir).filter((f) => f !== 'notPorted.ts').sort()) {
        const src = fs.readFileSync(path.join(hookDir, f), 'utf8');
        for (const m of src.matchAll(/export const (\w+) = notPortedHook<[^>]*>\(\s*(['"`])([\s\S]*?)\2\s*,?\s*\)/g)) {
            hooks.push(`- \`next/src/server/models/hooks/${f}\` ${m[1]}: ${m[3].replace(/\\\\/g, '\\')}. Registered where PHP runs it; throws NotPortedError until the domain port fills it in.`);
        }
    }
    const manual = MANUAL_STUBS;
    const md = [
        '# Models: what is not ported',
        '',
        'Generated by `npx tsx port/scripts/gen-models.ts --stubs` (in `next/`) from app/Models, port/manifest/models.json and the TS models; the hand-written part is MANUAL_STUBS in that script. Everything else in app/Models (94 models: config, casts, relations, scopes, accessors, constants) is ported in `next/src/server/models/`.',
        '',
        '## Hooks that throw NotPortedError',
        '',
        ...(hooks.length ? hooks : ['None.']),
        '',
        manual,
        '',
        `## Public model methods not ported (${count})`,
        '',
        'Mechanical: every public PHP method (and scope) of a model or its app trait with no method of the same name in the TS model. "needs" lists what the PHP body calls that has no port yet.',
        '',
        ...items,
    ].join('\n');
    fs.writeFileSync(path.join(repo, 'port/stubs/models.md'), md.replace(/\n{3,}/g, '\n\n').trimEnd() + '\n');
    console.log(`port/stubs/models.md: ${hooks.length} hook stub(s), ${count} unported method(s)`);
}

if (process.argv.includes('--stubs')) {
    writeStubs();
    process.exit(0);
}

let written = 0;
for (const m of models) {
    const name = basename(m.class);
    const file = path.join(outDir, `${name}.ts`);
    const code = generate(m);
    if (checkOnly) continue;
    if (fs.existsSync(file) && !force) continue;
    fs.writeFileSync(file, code);
    written++;
}
console.log(report.join('\n'));
console.log(`\n${written} model file(s) written to ${path.relative(root, outDir)}`);
