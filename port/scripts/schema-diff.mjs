#!/usr/bin/env node
/**
 * Compares the schema the Kysely migrations build with the one Laravel's
 * migrations built (port/manifest/schema.sql, schema.pgsql.sql, scripts/schema.mysql.sql).
 *
 *   node port/scripts/schema-diff.mjs                         # SQLite: build in memory, compare with schema.sql
 *   node port/scripts/schema-diff.mjs --dump /tmp/ours.sql    # also write our `sqlite3 .schema`-style dump
 *   node port/scripts/schema-diff.mjs --pg postgres://u:p@host:port/db [--migrate]
 *   node port/scripts/schema-diff.mjs --mysql mysql://u:p@host:port/db [--migrate]
 *
 * Both sides are real databases, introspected the same way, so formatting does not
 * matter (`default '0'` vs `default ('0')`, `on update no action`, statement order):
 *   - sqlite: schema.sql is loaded into an in-memory database; tables, columns
 *     (order, declared type, not null, default, primary key, autoincrement), indexes
 *     (unique, columns, partial predicate) and foreign keys (columns, target, actions)
 *     come from PRAGMAs on both.
 *   - pgsql / mysql: the reference dump is loaded into a temporary database on the same
 *     server (created and dropped by this script; needs CREATE DATABASE), then
 *     information_schema / pg_catalog are compared: columns, types, nullability,
 *     defaults, generated expressions, constraints, indexes, sequences.
 * `--migrate` first runs our migrations against the given database (npm run migrate).
 * sqlite_sequence and Kysely's kysely_migration / kysely_migration_lock are ignored.
 * Exits 0 and prints "0 differences" when the schemas match.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const nextDir = repo;
const requireNext = createRequire(path.join(nextDir, 'package.json'));
const IGNORED = new Set(['sqlite_sequence', 'kysely_migration', 'kysely_migration_lock']);

// ------------------------------------------------------------------ model + compare
// A schema is Map<table, { columns: [{ name, attrs: {k: v} }], indexes: Map, foreign: Map, props: Map }>.

function emptyTable() {
    return { columns: [], indexes: new Map(), foreign: new Map(), props: new Map() };
}

function compare(ours, ref) {
    const out = [];
    const names = [...new Set([...ref.keys(), ...ours.keys()])].sort();
    for (const t of names) {
        const a = ours.get(t);
        const b = ref.get(t);
        if (!a) {
            out.push([t, 'missing table (in the Laravel schema, not built by the migrations)']);
            continue;
        }
        if (!b) {
            out.push([t, 'extra table (built by the migrations, not in the Laravel schema)']);
            continue;
        }
        const ac = new Map(a.columns.map((c) => [c.name, c]));
        const bc = new Map(b.columns.map((c) => [c.name, c]));
        for (const c of b.columns) if (!ac.has(c.name)) out.push([t, `missing column ${c.name}`]);
        for (const c of a.columns) if (!bc.has(c.name)) out.push([t, `extra column ${c.name}`]);
        for (const c of b.columns) {
            const o = ac.get(c.name);
            if (!o) continue;
            for (const k of new Set([...Object.keys(c.attrs), ...Object.keys(o.attrs)])) {
                if (String(o.attrs[k]) !== String(c.attrs[k])) out.push([t, `column ${c.name}: ${k} is ${fmt(o.attrs[k])}, Laravel has ${fmt(c.attrs[k])}`]);
            }
        }
        const order = (cols, other) => cols.map((c) => c.name).filter((n) => other.has(n));
        if (order(a.columns, bc).join() !== order(b.columns, ac).join()) {
            out.push([t, `column order is (${order(a.columns, bc).join(', ')}), Laravel has (${order(b.columns, ac).join(', ')})`]);
        }
        for (const [kind, label] of [
            ['indexes', 'index'],
            ['foreign', 'foreign key'],
            ['props', ''],
        ]) {
            const x = a[kind];
            const y = b[kind];
            for (const [k, v] of y) {
                if (!x.has(k)) out.push([t, `missing ${label} ${k}: ${v}`.replace('  ', ' ')]);
                else if (x.get(k) !== v) out.push([t, `${label} ${k} is ${x.get(k)}, Laravel has ${v}`.trim()]);
            }
            for (const [k, v] of x) if (!y.has(k)) out.push([t, `extra ${label} ${k}: ${v}`.replace('  ', ' ')]);
        }
    }
    return out;
}

const fmt = (v) => (v === undefined || v === null ? 'none' : JSON.stringify(v));

function report(diffs, label) {
    let current = null;
    for (const [t, msg] of diffs) {
        if (t !== current) {
            console.log(`\n${t}`);
            current = t;
        }
        console.log(`  - ${msg}`);
    }
    console.log(`${diffs.length ? '\n' : ''}${label}: ${diffs.length} difference${diffs.length === 1 ? '' : 's'}`);
    return diffs.length ? 1 : 0;
}

// ------------------------------------------------------------------ sqlite

function normDefault(v) {
    if (v === null || v === undefined) return null;
    let s = String(v).trim();
    while (s.startsWith('(') && s.endsWith(')')) s = s.slice(1, -1).trim();
    if (/^current_timestamp$/i.test(s)) return 'CURRENT_TIMESTAMP';
    if (s.startsWith("'") && s.endsWith("'")) s = s.slice(1, -1).replaceAll("''", "'");
    return `'${s}'`;
}

const normExpr = (s) =>
    s
        .replace(/["`]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();

function introspectSqlite(db) {
    const schema = new Map();
    const rows = db.prepare("select type, name, tbl_name, sql from sqlite_master where sql is not null order by rowid").all();
    for (const r of rows.filter((x) => x.type === 'table' && !IGNORED.has(x.name))) {
        const t = emptyTable();
        const q = (s) => `"${s.replaceAll('"', '""')}"`;
        for (const c of db.prepare(`pragma table_xinfo(${q(r.name)})`).all()) {
            t.columns.push({
                name: c.name,
                attrs: { type: c.type.toLowerCase(), notNull: !!c.notnull, default: normDefault(c.dflt_value), primaryKey: c.pk, hidden: c.hidden },
            });
        }
        t.props.set('autoincrement', /\bautoincrement\b/i.test(r.sql) ? 'yes' : 'no');
        const fks = new Map();
        for (const f of db.prepare(`pragma foreign_key_list(${q(r.name)})`).all()) {
            const e = fks.get(f.id) ?? { from: [], to: [], table: f.table, onDelete: f.on_delete, onUpdate: f.on_update, match: f.match };
            e.from.push(f.from);
            e.to.push(f.to);
            fks.set(f.id, e);
        }
        for (const e of fks.values()) {
            t.foreign.set(`(${e.from.join(', ')})`, `references ${e.table}(${e.to.join(', ')}) on delete ${e.onDelete.toLowerCase()} on update ${e.onUpdate.toLowerCase()} match ${e.match.toLowerCase()}`);
        }
        for (const i of db.prepare(`pragma index_list(${q(r.name)})`).all()) {
            if (i.origin === 'pk') continue;
            const cols = db
                .prepare(`pragma index_xinfo(${q(i.name)})`)
                .all()
                .filter((x) => x.key)
                .map((x) => `${x.name ?? '<expr>'}${x.desc ? ' desc' : ''}${x.coll && x.coll !== 'BINARY' ? ` collate ${x.coll}` : ''}`);
            const sql = rows.find((x) => x.type === 'index' && x.name === i.name)?.sql ?? '';
            const where = /\bwhere\b([\s\S]*)$/i.exec(sql);
            t.indexes.set(i.name, `${i.unique ? 'unique ' : ''}(${cols.join(', ')})${where ? ` where ${normExpr(where[1])}` : ''}${i.origin !== 'c' ? ` origin ${i.origin}` : ''}`);
        }
        schema.set(r.name, t);
    }
    for (const r of rows.filter((x) => x.type !== 'table' && x.type !== 'index')) {
        (schema.get(r.tbl_name) ?? schema.set(r.tbl_name, emptyTable()).get(r.tbl_name)).props.set(`${r.type} ${r.name}`, normExpr(r.sql));
    }
    return schema;
}

/** The `sqlite3 .schema` text of a database (how port/scripts/generate.sh dumped schema.sql). */
function sqliteDotSchema(db) {
    return (
        db
            .prepare('select type, name, sql from sqlite_master where sql is not null order by rowid')
            .all()
            .map((r) => (r.type === 'table' && r.name !== 'sqlite_sequence' ? r.sql.replace(/^CREATE TABLE /, 'CREATE TABLE IF NOT EXISTS ') : r.sql) + ';')
            .join('\n') + '\n'
    );
}

function runTsx(args, env = {}) {
    const tsx = path.join(nextDir, 'node_modules', '.bin', 'tsx');
    const res = spawnSync(tsx, args, { cwd: nextDir, env: { ...process.env, ...env }, encoding: 'utf8' });
    if (res.status !== 0) {
        process.stderr.write(res.stdout + res.stderr);
        throw new Error(`tsx ${args.join(' ')} failed`);
    }
    return res.stdout;
}

function sqliteMode(opts) {
    const Database = requireNext('better-sqlite3');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'schema-diff-'));
    try {
        const file = path.join(tmp, 'ours.sqlite');
        runTsx(['scripts/schema-build.ts', file]);
        const ours = new Database(file, { readonly: true });
        if (opts.dump) fs.writeFileSync(opts.dump, sqliteDotSchema(ours));
        const ref = new Database(':memory:');
        const refSql = fs
            .readFileSync(opts.ref ?? path.join(repo, 'port/manifest/schema.sql'), 'utf8')
            .split('\n')
            .filter((l) => !l.startsWith('CREATE TABLE sqlite_sequence'))
            .join('\n');
        ref.exec(refSql);
        const code = report(compare(introspectSqlite(ours), introspectSqlite(ref)), 'sqlite');
        ours.close();
        ref.close();
        return code;
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

// ------------------------------------------------------------------ postgres

async function introspectPg(client) {
    const schema = new Map();
    const tables = (await client.query("select tablename from pg_catalog.pg_tables where schemaname = 'public' order by tablename")).rows.map((r) => r.tablename).filter((t) => !IGNORED.has(t));
    for (const t of tables) schema.set(t, emptyTable());
    const cols = await client.query(
        `select table_name, column_name, ordinal_position, data_type, udt_name, character_maximum_length, numeric_precision, numeric_scale,
                datetime_precision, is_nullable, column_default, is_generated, generation_expression, collation_name
         from information_schema.columns where table_schema = 'public' order by table_name, ordinal_position`,
    );
    for (const c of cols.rows) {
        const t = schema.get(c.table_name);
        if (!t) continue;
        t.columns.push({
            name: c.column_name,
            attrs: {
                type: c.udt_name,
                length: c.character_maximum_length,
                precision: c.data_type === 'numeric' ? `${c.numeric_precision},${c.numeric_scale}` : null,
                datetimePrecision: c.datetime_precision,
                nullable: c.is_nullable,
                default: c.column_default,
                generated: c.is_generated === 'ALWAYS' ? c.generation_expression : null,
                collation: c.collation_name,
            },
        });
    }
    const cons = await client.query(
        `select c.conrelid::regclass::text as table_name, c.conname, c.contype, pg_get_constraintdef(c.oid) as def
         from pg_catalog.pg_constraint c where c.connamespace = 'public'::regnamespace and c.conrelid <> 0`,
    );
    for (const c of cons.rows) {
        const t = schema.get(c.table_name.replace(/^public\./, '').replaceAll('"', ''));
        if (!t) continue;
        if (c.contype === 'f') t.foreign.set(c.conname, c.def);
        else t.props.set(`constraint ${c.conname}`, c.def);
    }
    const idx = await client.query("select tablename, indexname, indexdef from pg_catalog.pg_indexes where schemaname = 'public'");
    for (const i of idx.rows) schema.get(i.tablename)?.indexes.set(i.indexname, i.indexdef.replace(/ ON (public\.)?\w+ /, ' ON t '));
    const seqs = await client.query(
        `select s.sequence_name, s.data_type, s.start_value, s.increment, d.refobjid::regclass::text as owner_table, a.attname as owner_column
         from information_schema.sequences s
         join pg_catalog.pg_class sc on sc.relname = s.sequence_name and sc.relnamespace = 'public'::regnamespace
         left join pg_catalog.pg_depend d on d.objid = sc.oid and d.deptype = 'a' and d.classid = 'pg_class'::regclass
         left join pg_catalog.pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
         where s.sequence_schema = 'public'`,
    );
    for (const s of seqs.rows) {
        const owner = (s.owner_table ?? '').replace(/^public\./, '');
        const t = schema.get(owner) ?? (IGNORED.has(owner) ? null : schema.set(`(sequences)`, schema.get('(sequences)') ?? emptyTable()).get('(sequences)'));
        t?.props.set(`sequence ${s.sequence_name}`, `${s.data_type} start ${s.start_value} increment ${s.increment} owned by ${owner}.${s.owner_column ?? ''}`);
    }
    return schema;
}

function swapDatabase(url, name) {
    const u = new URL(url);
    u.pathname = `/${name}`;
    return u.toString();
}

async function pgMode(url, opts) {
    const pg = requireNext('pg');
    if (opts.migrate) runTsx(['src/server/db/cli.ts', 'migrate'], { DB_CONNECTION: 'pgsql', DB_URL: url });
    const refName = `schema_diff_ref_${process.pid}`;
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query(`drop database if exists ${refName}`);
    await admin.query(`create database ${refName}`);
    try {
        const ref = new pg.Client({ connectionString: swapDatabase(url, refName) });
        await ref.connect();
        let refSchema;
        try {
            const dump = fs
                .readFileSync(opts.ref ?? path.join(repo, 'port/manifest/schema.pgsql.sql'), 'utf8')
                .split('\n')
                .filter((l) => !l.startsWith('\\'))
                .join('\n');
            await ref.query(dump);
            await ref.query('select pg_catalog.set_config(\'search_path\', \'"$user", public\', false)');
            refSchema = await introspectPg(ref);
        } finally {
            await ref.end();
        }
        const ours = await introspectPg(admin);
        return report(compare(ours, refSchema), 'pgsql');
    } finally {
        await admin.query(`drop database if exists ${refName}`);
        await admin.end();
    }
}

// ------------------------------------------------------------------ mysql

async function introspectMysql(conn, dbName) {
    const schema = new Map();
    const [tables] = await conn.query("select table_name as t, engine as engine, table_collation as table_collation from information_schema.tables where table_schema = ? and table_type = 'BASE TABLE'", [dbName]);
    for (const r of tables) {
        if (IGNORED.has(r.t)) continue;
        const t = emptyTable();
        t.props.set('engine', `${r.engine} ${r.table_collation}`);
        schema.set(r.t, t);
    }
    const [cols] = await conn.query(
        `select table_name as t, column_name as c, column_type as column_type, is_nullable as is_nullable, column_default as column_default,
                extra as extra, generation_expression as generation_expression, collation_name as collation_name
         from information_schema.columns where table_schema = ? order by table_name, ordinal_position`,
        [dbName],
    );
    for (const c of cols) {
        schema.get(c.t)?.columns.push({
            name: c.c,
            attrs: {
                type: c.column_type,
                nullable: c.is_nullable,
                default: c.column_default,
                extra: c.extra.replace(/DEFAULT_GENERATED/, '').trim(),
                generated: c.generation_expression || null,
                collation: c.collation_name,
            },
        });
    }
    const [stats] = await conn.query(
        `select table_name as t, index_name as i, non_unique as non_unique, seq_in_index as seq_in_index, column_name as c, sub_part as sub_part, index_type as index_type
         from information_schema.statistics where table_schema = ? order by table_name, index_name, seq_in_index`,
        [dbName],
    );
    const idx = new Map();
    for (const s of stats) {
        const key = `${s.t}\u0000${s.i}`;
        const e = idx.get(key) ?? { t: s.t, i: s.i, unique: !Number(s.non_unique), type: s.index_type, cols: [] };
        e.cols.push(`${s.c}${s.sub_part ? `(${s.sub_part})` : ''}`);
        idx.set(key, e);
    }
    for (const e of idx.values()) schema.get(e.t)?.indexes.set(e.i, `${e.unique ? 'unique ' : ''}${e.type} (${e.cols.join(', ')})`);
    const [fks] = await conn.query(
        `select rc.table_name as t, rc.constraint_name as n, rc.referenced_table_name as rt, rc.delete_rule as delete_rule, rc.update_rule as update_rule,
                group_concat(k.column_name order by k.ordinal_position) as cols, group_concat(k.referenced_column_name order by k.ordinal_position) as rcols
         from information_schema.referential_constraints rc
         join information_schema.key_column_usage k on k.constraint_schema = rc.constraint_schema and k.constraint_name = rc.constraint_name and k.table_name = rc.table_name
         where rc.constraint_schema = ? group by rc.table_name, rc.constraint_name, rc.referenced_table_name, rc.delete_rule, rc.update_rule`,
        [dbName],
    );
    for (const f of fks) schema.get(f.t)?.foreign.set(f.n, `(${f.cols}) references ${f.rt}(${f.rcols}) on delete ${f.delete_rule} on update ${f.update_rule}`);
    return schema;
}

async function mysqlMode(url, opts) {
    const mysql = requireNext('mysql2/promise');
    if (opts.migrate) runTsx(['src/server/db/cli.ts', 'migrate'], { DB_CONNECTION: 'mysql', DB_URL: url });
    const dbName = decodeURIComponent(new URL(url).pathname.slice(1));
    const refName = `schema_diff_ref_${process.pid}`;
    const conn = await mysql.createConnection({ uri: url, multipleStatements: true, allowPublicKeyRetrieval: true });
    try {
        await conn.query(`drop database if exists \`${refName}\``);
        await conn.query(`create database \`${refName}\``);
        await conn.query(`use \`${refName}\``);
        await conn.query('set foreign_key_checks = 0');
        await conn.query(fs.readFileSync(opts.ref ?? path.join(nextDir, 'scripts/schema.mysql.sql'), 'utf8'));
        await conn.query('set foreign_key_checks = 1');
        const ref = await introspectMysql(conn, refName);
        const ours = await introspectMysql(conn, dbName);
        return report(compare(ours, ref), 'mysql');
    } finally {
        await conn.query(`drop database if exists \`${refName}\``);
        await conn.end();
    }
}

// ------------------------------------------------------------------ main

const args = process.argv.slice(2);
const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
};
const opts = { dump: opt('--dump'), ref: opt('--ref'), migrate: args.includes('--migrate') };
let code;
if (opt('--pg')) code = await pgMode(opt('--pg'), opts);
else if (opt('--mysql')) code = await mysqlMode(opt('--mysql'), opts);
else code = sqliteMode(opts);
process.exit(code);
