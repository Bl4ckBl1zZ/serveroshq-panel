#!/usr/bin/env node
/**
 * Writes tests/fixtures/laravel-source/*.json: the facts some Vitest cases used to read
 * straight from the PHP sources (app/Enums, every Activity::record call, the service
 * template files, database/migrations). The PHP app is gone from the tree, so the tests
 * read these instead; the regexes are the ones the tests used.
 *   node port/scripts/freeze-laravel-fixtures.mjs [<laravel tree>]   # default: port/oracle/tree.sh
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tree = process.argv[2] ?? execFileSync(path.join(repo, 'port/oracle/tree.sh'), { encoding: 'utf8' }).trim();
const out = path.join(repo, 'tests/fixtures/laravel-source');
fs.mkdirSync(out, { recursive: true });
const write = (name, data) => fs.writeFileSync(path.join(out, name), JSON.stringify(data, null, 1) + '\n');
const commit = fs.readFileSync(path.join(repo, 'port/oracle/LARAVEL_COMMIT'), 'utf8').trim();
const source = `Frozen from the Laravel app at ${commit} by port/scripts/freeze-laravel-fixtures.mjs.`;

// app/Enums/*.php: `case Name = 'value';` in declaration order.
const enumDir = path.join(tree, 'app/Enums');
const enums = {};
for (const file of fs.readdirSync(enumDir).sort()) {
    const php = fs.readFileSync(path.join(enumDir, file), 'utf8');
    enums[file.replace(/\.php$/, '')] = Object.fromEntries([...php.matchAll(/case (\w+) = '([^']*)';/g)].map((m) => [m[1], m[2]]));
}
write('enums.json', { source, enums });

// Every action the PHP app recorded, and the ones ActivityLine.php has a line for.
function phpFiles(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? phpFiles(full) : entry.name.endsWith('.php') ? [full] : [];
    });
}
const app = path.join(tree, 'app');
const actions = phpFiles(app)
    .sort()
    .flatMap((file) => [...fs.readFileSync(file, 'utf8').matchAll(/(?:Activity::(?:record|system)\([^,]+,|->record\()\s*'([a-z_]+\.[a-z_.]+)'/g)].map((m) => m[1]));
const lines = [...fs.readFileSync(path.join(app, 'Support/Activity/ActivityLine.php'), 'utf8').matchAll(/^\s*'([a-z_]+\.[a-z_.]+)' =>/gm)].map((m) => m[1]);
write('activity_actions.json', { source, actions, lines });

// resources/service-templates/*.php: the templates templates.json was written from.
const templates = fs
    .readdirSync(path.join(tree, 'resources/service-templates'))
    .filter((f) => f.endsWith('.php'))
    .map((f) => f.slice(0, -4))
    .sort();
write('service_template_files.json', { source, templates });

// database/migrations/*.php: the migrations table rows Laravel wrote.
const migrations = fs
    .readdirSync(path.join(tree, 'database/migrations'))
    .filter((f) => f.endsWith('.php'))
    .map((f) => f.replace(/\.php$/, ''))
    .sort();
write('migrations.json', { source, migrations });

console.log(`${Object.keys(enums).length} enums, ${actions.length} actions, ${templates.length} templates, ${migrations.length} migrations -> ${path.relative(repo, out)}`);
