/**
 * Generates the baseline table spec and the Kysely table types from the three
 * schema dumps of Laravel's migrations:
 *   port/manifest/schema.sql         sqlite3 .schema (Laravel's SQLite grammar)
 *   port/manifest/schema.pgsql.sql   pg_dump --schema-only (types, lengths, booleans, uuids)
 *   scripts/schema.mysql.sql    mysqldump --no-data (unsigned, text sizes, column order)
 *
 *   cd next && npx tsx scripts/gen-schema.ts
 *
 * Writes src/server/db/migrations/baseline.tables.ts and src/server/db/schema.ts.
 * Fails on anything the three dumps disagree about that is not a known
 * driver branch in the Laravel migrations, and checks that the compiler
 * (migrations/blueprint.ts) reproduces each dump's column types.
 *
 * Refresh the MySQL dump (throwaway mysql:8.4 on 127.0.0.1:53306):
 *   ORACLE_NETWORK=host ORACLE_ENV="-e DB_CONNECTION=mysql -e DB_HOST=127.0.0.1 -e DB_PORT=53306 \
 *     -e DB_DATABASE=laravel_mysql -e DB_USERNAME=root -e DB_PASSWORD=x -e DB_URL=" \
 *     port/oracle/run.sh php artisan migrate --force
 *   docker exec <mysql> mysqldump -uroot -px --no-data --skip-comments --skip-add-drop-table \
 *     --skip-set-charset laravel_mysql | sed -E 's/ AUTO_INCREMENT=[0-9]+//' | grep -v '^/\*!' \
 *     > scripts/schema.mysql.sql
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    columnType,
    resolveColumn,
    type ColumnDef,
    type ColumnKind,
    type ColumnSpec,
    type Dialect,
    type ForeignAction,
    type ForeignSpec,
    type IndexSpec,
    type TableSpec,
} from '../../src/server/db/migrations/blueprint';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const nextDir = repo;

// ---------------------------------------------------------------- dump model

interface DumpColumn {
    name: string;
    type: string;
    notNull: boolean;
    /** Canonical default: quotes and casts stripped, booleans as 0/1, CURRENT_TIMESTAMP. */
    default: string | null;
    autoIncrement: boolean;
    generated?: { expr: string; kind: 'virtual' | 'stored' };
}
interface DumpIndex {
    name: string;
    columns: string[];
    unique: boolean;
    where?: string;
}
interface DumpForeign {
    name?: string;
    columns: string[];
    on: string;
    references: string[];
    onDelete?: ForeignAction;
    onUpdate?: ForeignAction;
}
interface DumpTable {
    name: string;
    columns: DumpColumn[];
    primary: string[];
    indexes: DumpIndex[];
    foreign: DumpForeign[];
}
type Dump = Map<string, DumpTable>;

function table(dump: Dump, name: string): DumpTable {
    let t = dump.get(name);
    if (!t) {
        t = { name, columns: [], primary: [], indexes: [], foreign: [] };
        dump.set(name, t);
    }
    return t;
}

/** Splits on commas outside parentheses and quotes. */
function splitTopLevel(body: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let quote: string | null = null;
    let cur = '';
    for (const ch of body) {
        if (quote) {
            if (ch === quote) quote = null;
        } else if (ch === "'" || ch === '"' || ch === '`') {
            quote = ch;
        } else if (ch === '(') {
            depth++;
        } else if (ch === ')') {
            depth--;
        } else if (ch === ',' && depth === 0) {
            out.push(cur.trim());
            cur = '';
            continue;
        }
        cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}

const unquoteList = (s: string) =>
    s
        .split(',')
        .map((x) => x.trim().replace(/^["`]|["`]$/g, ''))
        .filter(Boolean);

function canonicalDefault(raw: string | undefined): string | null {
    if (raw === undefined) return null;
    let v = raw.trim();
    while (v.startsWith('(') && v.endsWith(')')) v = v.slice(1, -1).trim();
    if (v.toUpperCase() === 'NULL') return null;
    if (/^current_timestamp$/i.test(v)) return 'CURRENT_TIMESTAMP';
    v = v.replace(/::[a-z ]+(\(\d+\))?$/i, '');
    if (v === 'false') return '0';
    if (v === 'true') return '1';
    if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replaceAll("''", "'");
    return v;
}

const action = (s: string | undefined) => (s ? (s.toLowerCase() as ForeignAction) : undefined);

// ---------------------------------------------------------------- sqlite

function parseSqlite(text: string): { dump: Dump; order: string[] } {
    const dump: Dump = new Map();
    const order: string[] = [];
    for (const line of text.split('\n')) {
        let m = /^CREATE TABLE IF NOT EXISTS "(\w+)" \((.*)\);$/.exec(line);
        if (m) {
            const t = table(dump, m[1]);
            order.push(m[1]);
            for (const part of splitTopLevel(m[2])) {
                let p = /^foreign key\(([^)]*)\) references "(\w+)"\(([^)]*)\)(?: on delete (cascade|set null|restrict|no action))?(?: on update (cascade|set null|restrict|no action))?$/.exec(part);
                if (p) {
                    t.foreign.push({ columns: unquoteList(p[1]), on: p[2], references: unquoteList(p[3]), onDelete: action(p[4]), onUpdate: action(p[5]) });
                    continue;
                }
                p = /^primary key \(([^)]*)\)$/.exec(part);
                if (p) {
                    t.primary = unquoteList(p[1]);
                    continue;
                }
                p = /^"(\w+)" ([a-z]+(?:\(\d+\))?)(.*)$/.exec(part);
                if (!p) throw new Error(`sqlite: cannot parse ${part}`);
                const rest = p[3];
                const autoIncrement = / primary key autoincrement/.test(rest);
                if (autoIncrement) t.primary = [p[1]];
                const def = / default (.*)$/.exec(rest);
                t.columns.push({ name: p[1], type: p[2], notNull: / not null/.test(rest), default: canonicalDefault(def?.[1]), autoIncrement });
            }
            continue;
        }
        m = /^CREATE (UNIQUE )?INDEX "?(\w+)"? on "?(\w+)"? \(([^)]*)\)(?: where (.*))?;$/.exec(line);
        if (m) {
            table(dump, m[3]).indexes.push({ name: m[2], unique: !!m[1], columns: unquoteList(m[4]), where: m[5] });
            continue;
        }
        if (line.trim() && !line.startsWith('CREATE TABLE sqlite_sequence')) throw new Error(`sqlite: unexpected line ${line}`);
    }
    return { dump, order };
}

// ---------------------------------------------------------------- postgres

const pgTypes = [
    /^character varying\(\d+\)/,
    /^character\(\d+\)/,
    /^timestamp\(\d\) without time zone/,
    /^numeric\(\d+,\d+\)/,
    /^double precision/,
    /^(bigint|integer|smallint|boolean|text|jsonb|json|uuid|date)/,
];

function parsePg(text: string): Dump {
    const dump: Dump = new Map();
    const serial = new Map<string, 'integer' | 'bigint'>();
    const seqType = new Map<string, string>();
    const body = text
        .split('\n')
        .filter((l) => !l.startsWith('--') && !l.startsWith('\\'))
        .join('\n');
    for (const raw of body.split(/;\n/)) {
        const stmt = raw.trim();
        if (!stmt) continue;
        let m = /^CREATE TABLE public\.(\w+) \(\n([\s\S]*)\n\)$/.exec(stmt);
        if (m) {
            const t = table(dump, m[1]);
            for (const line of m[2].split('\n')) {
                const c = /^ {4}"?(\w+)"? (.*?),?$/.exec(line);
                if (!c) throw new Error(`pg: cannot parse ${line}`);
                let rest = c[2];
                const tm = pgTypes.map((re) => re.exec(rest)).find(Boolean);
                if (!tm) throw new Error(`pg: unknown type in ${line}`);
                const type = tm[0];
                rest = rest.slice(type.length);
                const col: DumpColumn = { name: c[1], type, notNull: / NOT NULL$/.test(rest), default: null, autoIncrement: false };
                rest = rest.replace(/ NOT NULL$/, '');
                const g = /^ GENERATED ALWAYS AS \((.*)\) STORED$/.exec(rest);
                if (g) col.generated = { expr: g[1], kind: 'stored' };
                const d = /^ DEFAULT (.*)$/.exec(rest);
                if (d) col.default = canonicalDefault(d[1]);
                t.columns.push(col);
            }
            continue;
        }
        m = /^CREATE SEQUENCE public\.(\w+)\n\s+(?:AS (\w+)\n)?/.exec(stmt);
        if (m) {
            seqType.set(m[1], m[2] ?? 'bigint');
            continue;
        }
        m = /^ALTER TABLE ONLY public\.(\w+) ALTER COLUMN (\w+) SET DEFAULT nextval\('public\.(\w+)'::regclass\)$/.exec(stmt);
        if (m) {
            serial.set(`${m[1]}.${m[2]}`, seqType.get(m[3]) === 'integer' ? 'integer' : 'bigint');
            continue;
        }
        m = /^ALTER TABLE ONLY public\.(\w+)\n\s+ADD CONSTRAINT (\w+) (PRIMARY KEY|UNIQUE) \(([^)]*)\)$/.exec(stmt);
        if (m) {
            const t = table(dump, m[1]);
            if (m[3] === 'PRIMARY KEY') t.primary = unquoteList(m[4]);
            else t.indexes.push({ name: m[2], unique: true, columns: unquoteList(m[4]) });
            continue;
        }
        m = /^ALTER TABLE ONLY public\.(\w+)\n\s+ADD CONSTRAINT (\w+) FOREIGN KEY \(([^)]*)\) REFERENCES public\.(\w+)\(([^)]*)\)(?: ON UPDATE (CASCADE|SET NULL|RESTRICT))?(?: ON DELETE (CASCADE|SET NULL|RESTRICT))?$/.exec(stmt);
        if (m) {
            table(dump, m[1]).foreign.push({ name: m[2], columns: unquoteList(m[3]), on: m[4], references: unquoteList(m[5]), onUpdate: action(m[6]), onDelete: action(m[7]) });
            continue;
        }
        m = /^CREATE (UNIQUE )?INDEX (\w+) ON public\.(\w+) USING btree \(([^)]*)\)(?: WHERE (.*))?$/.exec(stmt);
        if (m) {
            table(dump, m[3]).indexes.push({ name: m[2], unique: !!m[1], columns: unquoteList(m[4]), where: m[5] });
            continue;
        }
        if (/^(SET |SELECT pg_catalog|ALTER SEQUENCE)/.test(stmt)) continue;
        throw new Error(`pg: unexpected statement ${stmt.slice(0, 200)}`);
    }
    for (const [key, kind] of serial) {
        const [t, c] = key.split('.');
        const col = dump.get(t)!.columns.find((x) => x.name === c)!;
        col.autoIncrement = true;
        col.type = kind === 'integer' ? 'serial' : 'bigserial';
    }
    return dump;
}

// ---------------------------------------------------------------- mysql

function parseMysql(text: string): Dump {
    const dump: Dump = new Map();
    for (const m of text.matchAll(/^CREATE TABLE `(\w+)` \(\n([\s\S]*?)\n\) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;$/gm)) {
        const t = table(dump, m[1]);
        for (const line of m[2].split('\n')) {
            const l = line.trim().replace(/,$/, '');
            let p = /^PRIMARY KEY \(([^)]*)\)$/.exec(l);
            if (p) {
                t.primary = unquoteList(p[1]);
                continue;
            }
            p = /^(UNIQUE )?KEY `(\w+)` \(([^)]*)\)$/.exec(l);
            if (p) {
                t.indexes.push({ name: p[2], unique: !!p[1], columns: unquoteList(p[3]) });
                continue;
            }
            p = /^CONSTRAINT `(\w+)` FOREIGN KEY \(([^)]*)\) REFERENCES `(\w+)` \(([^)]*)\)(?: ON DELETE (CASCADE|SET NULL|RESTRICT))?(?: ON UPDATE (CASCADE|SET NULL|RESTRICT))?$/.exec(l);
            if (p) {
                t.foreign.push({ name: p[1], columns: unquoteList(p[2]), on: p[3], references: unquoteList(p[4]), onDelete: action(p[5]), onUpdate: action(p[6]) });
                continue;
            }
            p = /^`(\w+)` ([a-z]+(?:\(\d+(?:,\d+)?\))?(?: unsigned)?)(.*)$/.exec(l);
            if (!p) throw new Error(`mysql: cannot parse ${l}`);
            let rest = p[3].replace(/ COLLATE utf8mb4_unicode_ci/, '');
            const col: DumpColumn = { name: p[1], type: p[2], notNull: / NOT NULL/.test(rest), default: null, autoIncrement: / AUTO_INCREMENT/.test(rest) };
            const g = / GENERATED ALWAYS AS \((.*)\) (VIRTUAL|STORED)/.exec(rest);
            if (g) {
                col.generated = { expr: g[1], kind: g[2] === 'VIRTUAL' ? 'virtual' : 'stored' };
                rest = rest.replace(g[0], '');
            }
            const d = / DEFAULT ('(?:[^']|'')*'|\w+)/.exec(rest);
            if (d) col.default = canonicalDefault(d[1]);
            t.columns.push(col);
        }
    }
    return dump;
}

// ---------------------------------------------------------------- derive

const problems: string[] = [];
const fail = (msg: string) => problems.push(msg);

/** Logical Laravel column type from the MySQL type (most precise) and the pg type. */
function logicalType(my: DumpColumn, pg: DumpColumn | undefined): Pick<ColumnDef, 'type' | 'length' | 'precision' | 'scale' | 'unsigned'> {
    const m = /^([a-z]+)(?:\((\d+)(?:,(\d+))?\))?( unsigned)?$/.exec(my.type);
    if (!m) throw new Error(`mysql type ${my.type}`);
    const [, base, a, b, uns] = m;
    const unsigned = uns ? { unsigned: true } : {};
    if (my.autoIncrement) return { type: base === 'bigint' ? 'bigIncrements' : 'increments' };
    const ints: Record<string, ColumnKind> = { bigint: 'bigInteger', int: 'integer', mediumint: 'mediumInteger', smallint: 'smallInteger' };
    if (ints[base]) return { type: ints[base], ...unsigned };
    if (base === 'tinyint') return a === '1' && pg?.type === 'boolean' ? { type: 'boolean' } : { type: 'tinyInteger', ...unsigned };
    if (base === 'varchar') return { type: 'string', length: Number(a) };
    if (base === 'char') return pg?.type === 'uuid' && a === '36' ? { type: 'uuid' } : { type: 'char', length: Number(a) };
    const plain: Record<string, ColumnKind> = { text: 'text', mediumtext: 'mediumText', longtext: 'longText', json: 'json', date: 'date', double: 'float' };
    if (plain[base]) return { type: plain[base] };
    if (base === 'timestamp') return a ? { type: 'timestamp', precision: Number(a) } : { type: 'timestamp' };
    if (base === 'decimal') return { type: 'decimal', precision: Number(a), scale: Number(b) };
    throw new Error(`no logical type for mysql ${my.type}`);
}

function sqliteFallbackType(sq: DumpColumn): Pick<ColumnDef, 'type'> {
    const map: Record<string, ColumnKind> = { varchar: 'string', text: 'text', integer: 'integer', datetime: 'timestamp', 'tinyint(1)': 'boolean', date: 'date', float: 'float', numeric: 'decimal' };
    const type = map[sq.type];
    if (!type) throw new Error(`no logical type for sqlite ${sq.type}`);
    return { type };
}

/** The dump's type spelled like blueprint.columnType() spells it. */
function dumpTypeAsCompiled(c: DumpColumn, dialect: Dialect): string {
    if (dialect === 'pgsql') {
        return c.type
            .replace(/^character varying/, 'varchar')
            .replace(/^character\(/, 'char(')
            .replace(/^numeric\((\d+),(\d+)\)/, 'decimal($1, $2)');
    }
    return c.type;
}

function sameDefault(def: ColumnDef, c: DumpColumn): boolean {
    const want = def.useCurrent ? 'CURRENT_TIMESTAMP' : (def.default ?? null);
    return want === c.default;
}

function derive(sqlite: Dump, order: string[], pg: Dump, my: Dump): TableSpec[] {
    const names = new Set([...sqlite.keys(), ...pg.keys(), ...my.keys()]);
    for (const n of names) {
        if (!sqlite.has(n) || !pg.has(n) || !my.has(n)) fail(`table ${n} missing in a dump (sqlite ${sqlite.has(n)}, pg ${pg.has(n)}, mysql ${my.has(n)})`);
    }
    const dumps: Record<Dialect, Dump> = { sqlite, pgsql: pg, mysql: my };
    const tables: TableSpec[] = [];
    for (const name of order) {
        const sq = sqlite.get(name)!;
        const pt = pg.get(name)!;
        const mt = my.get(name)!;
        const spec: TableSpec = { name, columns: [], indexes: [], foreign: [] };

        // Columns: sqlite order, then columns only some dialects have.
        const colNames: string[] = sq.columns.map((c) => c.name);
        for (const c of [...pt.columns, ...mt.columns]) if (!colNames.includes(c.name)) colNames.push(c.name);
        for (const cn of colNames) {
            const per: Record<Dialect, DumpColumn | undefined> = {
                sqlite: sq.columns.find((c) => c.name === cn),
                pgsql: pt.columns.find((c) => c.name === cn),
                mysql: mt.columns.find((c) => c.name === cn),
            };
            const present = (Object.keys(per) as Dialect[]).filter((d) => per[d]);
            // The logical type comes from a dialect where the column is a plain (non generated) column.
            const base: ColumnDef =
                per.mysql && !per.mysql.generated
                    ? { name: cn, ...logicalType(per.mysql, per.pgsql) }
                    : per.pgsql && !per.pgsql.generated && per.mysql
                      ? { name: cn, ...logicalType(per.mysql, per.pgsql) }
                      : per.sqlite
                        ? { name: cn, ...sqliteFallbackType(per.sqlite) }
                        : { name: cn, ...logicalType(per.mysql!, per.pgsql) };
            const ref = per.mysql && !per.mysql.generated ? per.mysql : (per.pgsql ?? per.sqlite ?? per.mysql)!;
            if (!ref.notNull && !ref.autoIncrement) base.nullable = true;
            if (ref.default === 'CURRENT_TIMESTAMP') base.useCurrent = true;
            else if (ref.default !== null) base.default = ref.default;
            const spec_: ColumnSpec = { ...base };
            if (present.length < 3) spec_.only = present;
            for (const d of present) {
                const c = per[d]!;
                const resolved = resolveColumn(spec_, d)!;
                const o: Partial<ColumnDef> = {};
                if (columnType(resolved, d) !== dumpTypeAsCompiled(c, d) && !(d === 'pgsql' && c.autoIncrement)) {
                    o.rawType = dumpTypeAsCompiled(c, d);
                }
                if (d === 'pgsql' && c.autoIncrement && columnType(resolved, d) !== c.type) fail(`${name}.${cn}: pg ${c.type} vs ${columnType(resolved, d)}`);
                const nullable = !c.notNull && !c.autoIncrement;
                if (!!resolved.nullable !== nullable) o.nullable = nullable;
                if (!sameDefault(resolved, c)) {
                    if (c.default === 'CURRENT_TIMESTAMP') o.useCurrent = true;
                    else if (c.default !== null) o.default = c.default;
                    else fail(`${name}.${cn}: ${d} has no default, others ${resolved.default ?? resolved.useCurrent}`);
                }
                if (c.generated) {
                    if (c.generated.kind === 'virtual') o.virtualAs = c.generated.expr;
                    else o.storedAs = c.generated.expr;
                }
                if (Object.keys(o).length) (spec_.dialects ??= {})[d] = o;
            }
            spec.columns.push(spec_);
        }

        // Column order per dialect.
        for (const d of ['pgsql', 'mysql'] as const) {
            const actual = dumps[d].get(name)!.columns.map((c) => c.name);
            const natural = spec.columns.filter((c) => !c.only || c.only.includes(d)).map((c) => c.name);
            if (actual.join() !== natural.join()) (spec.columnOrder ??= {})[d] = actual;
        }

        // Primary key.
        const autoPk = spec.columns.find((c) => c.type === 'increments' || c.type === 'bigIncrements');
        for (const d of ['sqlite', 'pgsql', 'mysql'] as const) {
            const pk = dumps[d].get(name)!.primary;
            if (autoPk ? pk.join() !== autoPk.name : pk.join() !== sq.primary.join()) fail(`${name}: ${d} primary key ${pk} differs`);
        }
        if (!autoPk && sq.primary.length) spec.primary = sq.primary;

        // Indexes: sqlite's, then dialect variants.
        const fkNames = new Set(pt.foreign.map((f) => f.name));
        for (const idx of sq.indexes) {
            const variants: Record<Dialect, DumpIndex | undefined> = {
                sqlite: idx,
                // PostgreSQL cuts identifiers to 63 bytes, as it will for ours.
                pgsql: pt.indexes.find((i) => i.name === idx.name.slice(0, 63)),
                mysql:
                    mt.indexes.find((i) => i.name === idx.name) ??
                    // A Laravel migration may name the index only on MySQL (64-character limit).
                    mt.indexes.find((i) => !sq.indexes.some((x) => x.name === i.name) && i.unique === idx.unique && i.columns.join() === idx.columns.join()),
            };
            const same = (i: DumpIndex | undefined, d: Dialect) =>
                i && i.unique === idx.unique && i.columns.join() === idx.columns.join() && (d !== 'mysql' || i.name === idx.name);
            const shared = (Object.keys(variants) as Dialect[]).filter((d) => same(variants[d], d));
            const entry: IndexSpec = { name: idx.name, columns: idx.columns };
            if (idx.unique) entry.unique = true;
            if (idx.where) entry.where = idx.where;
            if (shared.length < 3) entry.only = shared;
            spec.indexes.push(entry);
            for (const d of ['pgsql', 'mysql'] as const) {
                const v = variants[d];
                if (!v) fail(`${name}: index ${idx.name} missing on ${d}`);
                else if (!shared.includes(d)) {
                    if (d !== 'mysql') fail(`${name}: index ${idx.name} differs on ${d}`);
                    const e: IndexSpec = { name: v.name, columns: v.columns, only: [d] };
                    if (v.unique) e.unique = true;
                    spec.indexes.push(e);
                }
            }
        }
        for (const d of ['pgsql', 'mysql'] as const) {
            for (const i of dumps[d].get(name)!.indexes) {
                if (sq.indexes.some((x) => x.name.slice(0, d === 'pgsql' ? 63 : 64) === i.name)) continue;
                if (spec.indexes.some((x) => x.only?.includes(d) && x.name === i.name)) continue;
                // MySQL creates an index per foreign key that no other index covers.
                if (d === 'mysql' && fkNames.has(i.name) && i.columns.length === 1) continue;
                fail(`${name}: index ${i.name} only on ${d}`);
            }
        }

        // Foreign keys: pg names, sqlite order.
        for (const f of sq.foreign) {
            const p = pt.foreign.find((x) => x.columns.join() === f.columns.join());
            const m = p && mt.foreign.find((x) => x.name === p.name);
            if (!p || !m) {
                fail(`${name}: foreign key on ${f.columns} missing on pg/mysql`);
                continue;
            }
            for (const x of [p, m]) {
                if (x.on !== f.on || x.references.join() !== f.references.join() || x.onDelete !== f.onDelete) fail(`${name}: foreign key ${p.name} differs`);
            }
            const fk: ForeignSpec = { name: p.name!, columns: f.columns, on: f.on, references: f.references };
            if (f.onDelete) fk.onDelete = f.onDelete;
            // `on update no action` only appears in tables SQLite rebuilt; it is the default.
            if (f.onUpdate && f.onUpdate !== 'no action') fk.onUpdate = f.onUpdate;
            spec.foreign.push(fk);
        }
        if (pt.foreign.length !== sq.foreign.length || mt.foreign.length !== sq.foreign.length) fail(`${name}: foreign key count differs`);
        tables.push(spec);
    }
    return tables;
}

// ---------------------------------------------------------------- emit

function lit(v: unknown): string {
    if (typeof v === 'string') return `'${v.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
    if (Array.isArray(v)) return `[${v.map(lit).join(', ')}]`;
    if (v && typeof v === 'object') {
        return `{ ${Object.entries(v)
            .filter(([, x]) => x !== undefined)
            .map(([k, x]) => `${/^\w+$/.test(k) ? k : lit(k)}: ${lit(x)}`)
            .join(', ')} }`;
    }
    return String(v);
}

function emitTables(tables: TableSpec[], laravelMigrations: string[]): string {
    const out: string[] = [];
    out.push(`/**
 * GENERATED by scripts/gen-schema.ts from Laravel's schema dumps (port/manifest/schema.sql,
 * port/manifest/schema.pgsql.sql, scripts/schema.mysql.sql). Do not edit by hand:
 * change the generator or add a new migration.
 *
 * The baseline: every table the Laravel migrations created, as a declarative spec
 * that migrations/blueprint.ts compiles for sqlite, pgsql and mysql.
 */
import type { TableSpec } from './blueprint';

/** The last Laravel migration; a database whose \`migrations\` table has it already has this schema. */
export const LATEST_LARAVEL_MIGRATION = ${lit(laravelMigrations[laravelMigrations.length - 1])};

/** Every Laravel migration, recorded in \`migrations\` on fresh installs (as \`php artisan migrate\` would). */
export const LARAVEL_MIGRATIONS: readonly string[] = [
${laravelMigrations.map((m) => `    ${lit(m)},`).join('\n')}
];

export const baselineTables: readonly TableSpec[] = [`);
    for (const t of tables) {
        out.push('    {');
        out.push(`        name: ${lit(t.name)},`);
        out.push('        columns: [');
        for (const c of t.columns) out.push(`            ${lit(c)},`);
        out.push('        ],');
        if (t.primary) out.push(`        primary: ${lit(t.primary)},`);
        out.push(`        indexes: [${t.indexes.length ? '\n' + t.indexes.map((i) => `            ${lit(i)},`).join('\n') + '\n        ' : ''}],`);
        out.push(`        foreign: [${t.foreign.length ? '\n' + t.foreign.map((f) => `            ${lit(f)},`).join('\n') + '\n        ' : ''}],`);
        if (t.columnOrder) out.push(`        columnOrder: ${lit(t.columnOrder)},`);
        out.push('    },');
    }
    out.push('];', '');
    return out.join('\n');
}

const pascal = (s: string) => s.replace(/(^|_)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase());

function tsColumn(c: ColumnSpec): string {
    const def = resolveColumn(c, 'sqlite')!;
    let sel: string;
    let ins: string;
    switch (def.type) {
        case 'increments':
        case 'bigIncrements':
        case 'tinyInteger':
        case 'smallInteger':
        case 'mediumInteger':
        case 'integer':
        case 'bigInteger':
        case 'float':
            sel = ins = 'number';
            break;
        case 'boolean':
            sel = ins = 'Bool';
            break;
        case 'decimal':
            sel = ins = 'Decimal';
            break;
        case 'timestamp':
        case 'date':
            sel = 'string';
            ins = 'string | Date';
            break;
        default:
            sel = ins = 'string';
    }
    if (def.nullable) {
        sel += ' | null';
        ins += ' | null';
    }
    const generatedSomewhere = Object.values(c.dialects ?? {}).some((o) => o?.storedAs || o?.virtualAs);
    const optional = def.type === 'increments' || def.type === 'bigIncrements' || def.default !== undefined || def.useCurrent || generatedSomewhere;
    if (sel === ins) return optional ? `Generated<${sel}>` : sel;
    if (!optional) return def.nullable ? 'Timestamp | null' : 'Timestamp';
    return `ColumnType<${sel}, ${ins} | undefined, ${ins}>`;
}

function emitTypes(tables: TableSpec[]): string {
    const out: string[] = [];
    out.push(`/**
 * GENERATED by scripts/gen-schema.ts: Kysely table types for every table of the
 * Laravel schema (\`db().selectFrom('users')\` is typed by \`UsersTable\`).
 *
 * Read types are what the drivers return after db/index.ts normalises them:
 *   - datetimes and dates: 'Y-m-d H:i:s' / 'Y-m-d' strings; writes also take a Date.
 *   - json: the raw JSON string (decode it yourself, like an Eloquent cast).
 *   - booleans: 0/1 on sqlite and mysql, true/false on pgsql (\`Bool\`).
 *   - bigints: numbers. decimals: string on pgsql/mysql, number on sqlite (\`Decimal\`).
 * Columns that exist only on MySQL (virtual columns backing unique indexes) are left out.
 */
import type { ColumnType, Generated } from 'kysely';

/** A boolean column: tinyint(1) 0/1 on sqlite and mysql, boolean on pgsql. */
export type Bool = number | boolean;
/** A decimal column: numeric strings on pgsql/mysql, numbers on sqlite. */
export type Decimal = string | number;
/** A datetime or date column: read as a string, written as a string or a Date. */
export type Timestamp = ColumnType<string, string | Date, string | Date>;
`);
    for (const t of tables) {
        out.push(`export interface ${pascal(t.name)}Table {`);
        for (const c of t.columns) {
            if (c.only && !c.only.includes('sqlite')) continue;
            out.push(`    ${/^[a-z_][a-z0-9_]*$/.test(c.name) ? c.name : lit(c.name)}: ${tsColumn(c)};`);
        }
        out.push('}', '');
    }
    out.push('export interface DB {');
    for (const t of tables) out.push(`    ${t.name}: ${pascal(t.name)}Table;`);
    out.push('}', '');
    return out.join('\n');
}

// ---------------------------------------------------------------- main

const { dump: sqliteDump, order } = parseSqlite(fs.readFileSync(path.join(repo, 'port/manifest/schema.sql'), 'utf8'));
const pgDump = parsePg(fs.readFileSync(path.join(repo, 'port/manifest/schema.pgsql.sql'), 'utf8'));
const mysqlDump = parseMysql(fs.readFileSync(path.join(repo, 'scripts/schema.mysql.sql'), 'utf8'));
const tables = derive(sqliteDump, order, pgDump, mysqlDump);
if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
}
// database/migrations/*.php of the Laravel app (port/scripts/freeze-laravel-fixtures.mjs).
const laravelMigrations = (JSON.parse(fs.readFileSync(path.join(repo, 'tests/fixtures/laravel-source/migrations.json'), 'utf8')) as { migrations: string[] }).migrations;

fs.writeFileSync(path.join(nextDir, 'src/server/db/migrations/baseline.tables.ts'), emitTables(tables, laravelMigrations));
fs.writeFileSync(path.join(nextDir, 'src/server/db/schema.ts'), emitTypes(tables));
const overrides = tables.flatMap((t) => t.columns.filter((c) => c.dialects || c.only).map((c) => `${t.name}.${c.name} ${JSON.stringify({ only: c.only, dialects: c.dialects })}`));
console.log(`${tables.length} tables, ${tables.reduce((n, t) => n + t.columns.length, 0)} columns; dialect overrides:\n  ${overrides.join('\n  ')}`);
for (const t of tables) if (t.columnOrder) console.log(`column order differs: ${t.name} (${Object.keys(t.columnOrder).join(', ')})`);
