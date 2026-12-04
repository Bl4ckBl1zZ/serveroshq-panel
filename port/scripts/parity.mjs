#!/usr/bin/env node
/**
 * The single "done" metric for the port.
 *
 *   node port/scripts/parity.mjs            # runs Vitest (JSON reporter) + the registry status, then reports
 *   node port/scripts/parity.mjs --no-run   # reuse port/.vitest-results.json and port/registry-status.json
 *   node port/scripts/parity.mjs --all      # also list original test files with nothing ported
 *
 * Tests: every executed Pest case (port/manifest/test_results.json, datasets expanded) is
 * matched to a Vitest case by file mapping (tests/Feature/Foo/BarTest.php ->
 * tests/Feature/Foo/Bar.test.ts) and exact name: Pest's junit name is
 * "it <title>" for it() and "<title>" for test(); datasets append
 * ` with data set "<label>"` (use pestIt()/pestTest() from tests/harness).
 * skip/todo count as not ported.
 *
 * Registries (from scripts/registry-status.ts): routes still notPorted, pages without a
 * React page, models/jobs/commands/schedule/MCP tools/listeners/mail not ported.
 * Writes port/parity.json.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const nextDir = repo;
const args = new Set(process.argv.slice(2));
const vitestOut = path.join(repo, 'port', '.vitest-results.json');
const registryOut = path.join(repo, 'port', 'registry-status.json');
const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

if (!args.has('--no-run')) {
    spawnSync('npx', ['vitest', 'run', '--reporter=json', `--outputFile=${vitestOut}`], { cwd: nextDir, stdio: ['ignore', 'ignore', 'inherit'] });
    execFileSync('npx', ['tsx', 'scripts/registry-status.ts', registryOut], { cwd: nextDir, stdio: ['ignore', 'ignore', 'inherit'] });
}

// ---------------------------------------------------------------- tests
const results = read(path.join(repo, 'port/manifest/test_results.json'));
const declared = read(path.join(repo, 'port/manifest/tests.json'));
const expectedByFile = new Map();
// PHPUnit-class tests (`class FooTest extends TestCase`) are reported by junit as
// "Foo (Tests\Feature\Auth\Foo)::Some test name": map them back to their file.
const phpunitFile = (file) => {
    const m = /^.* \(Tests\\(.+)\)$/.exec(file);
    return m ? `tests/${m[1].replace(/\\/g, '/')}Test.php` : file;
};
for (const c of results.cases) {
    const file = phpunitFile(c.file.split('::')[0]);
    if (!expectedByFile.has(file)) expectedByFile.set(file, []);
    expectedByFile.get(file).push(c.name);
}
for (const s of declared.suites) if (!expectedByFile.has(s.file)) expectedByFile.set(s.file, []);

const toNext = (phpFile) => phpFile.replace(/Test\.php$/, '.test.ts');
const vitest = fs.existsSync(vitestOut) ? read(vitestOut) : { testResults: [] };
const vitestByFile = new Map();
for (const f of vitest.testResults ?? []) {
    const rel = path.relative(repo, f.name).split(path.sep).join('/');
    vitestByFile.set(rel, f.assertionResults ?? []);
}

const perFile = [];
const totals = { expected: 0, ported: 0, passing: 0, failing: 0, missing: 0, files: 0, files_complete: 0 };
const mappedNextFiles = new Set();
for (const [phpFile, expected] of [...expectedByFile.entries()].sort()) {
    const nextFile = toNext(phpFile);
    mappedNextFiles.add(nextFile);
    const cases = vitestByFile.get(nextFile) ?? [];
    const byName = new Map();
    for (const c of cases) {
        const title = [...(c.ancestorTitles ?? []), c.title].join(' → ');
        byName.set(title, c.status);
    }
    let ported = 0;
    let passing = 0;
    let failing = 0;
    const missing = [];
    const matched = new Set();
    for (const name of expected) {
        const candidates = [name, name.replace(/^it /, '')];
        const hit = candidates.find((n) => byName.has(n));
        const status = hit ? byName.get(hit) : undefined;
        if (!hit || status === 'skipped' || status === 'pending' || status === 'todo') {
            missing.push(name);
            continue;
        }
        matched.add(hit);
        ported++;
        if (status === 'passed') passing++;
        else failing++;
    }
    const unmatched = [...byName.keys()].filter((n) => !matched.has(n));
    perFile.push({ original: phpFile, port: nextFile, expected: expected.length, ported, passing, failing, missing: missing.length, missing_names: missing, unmatched });
    totals.expected += expected.length;
    totals.ported += ported;
    totals.passing += passing;
    totals.failing += failing;
    totals.missing += missing.length;
    totals.files++;
    if (expected.length > 0 && passing === expected.length) totals.files_complete++;
}

// Vitest files that are not ports of a Pest file (framework/foundation tests).
const foundation = { files: 0, tests: 0, passing: 0, failing: 0 };
for (const [file, cases] of vitestByFile) {
    if (mappedNextFiles.has(file)) continue;
    foundation.files++;
    for (const c of cases) {
        foundation.tests++;
        if (c.status === 'passed') foundation.passing++;
        else if (c.status === 'failed') foundation.failing++;
    }
}

// ---------------------------------------------------------------- registries
const reg = fs.existsSync(registryOut) ? read(registryOut) : {};
const count = (list, pred) => (list ?? []).filter(pred).length;
const isPorted = (x) => x.status === 'ported' || x.ported === true;
const registries = {
    routes: { total: (reg.routes ?? []).length, ported: count(reg.routes, isPorted), not_ported: count(reg.routes, (x) => !isPorted(x)) },
    middleware: { total: (reg.middleware ?? []).length, ported: count(reg.middleware, isPorted), not_ported: count(reg.middleware, (x) => !isPorted(x)) },
    pages: { total: (reg.pages ?? []).length, ported: count(reg.pages, isPorted), not_ported: count(reg.pages, (x) => !isPorted(x)) },
    models: { total: (reg.models ?? []).length, ported: count(reg.models, isPorted), not_ported: count(reg.models, (x) => !isPorted(x)) },
    jobs: { total: (reg.jobs ?? []).length, ported: count(reg.jobs, isPorted), not_ported: count(reg.jobs, (x) => !isPorted(x)) },
    commands: { total: count(reg.commands, (x) => x.status !== 'n/a'), ported: count(reg.commands, isPorted), not_ported: count(reg.commands, (x) => x.status !== 'n/a' && !isPorted(x)) },
    mcp_tools: { total: (reg.mcp_tools ?? []).length, ported: count(reg.mcp_tools, isPorted), not_ported: count(reg.mcp_tools, (x) => !isPorted(x)) },
    listeners: { total: (reg.listeners ?? []).length, ported: count(reg.listeners, isPorted), not_ported: count(reg.listeners, (x) => !isPorted(x)) },
    mailables: { total: (reg.mailables ?? []).length, ported: count(reg.mailables, isPorted), not_ported: count(reg.mailables, (x) => !isPorted(x)) },
    notifications: { total: (reg.notifications ?? []).length, ported: count(reg.notifications, isPorted), not_ported: count(reg.notifications, (x) => !isPorted(x)) },
};
for (const [edition, entries] of Object.entries(reg.schedule ?? {})) {
    registries[`schedule_${edition}`] = { total: entries.length, ported: count(entries, isPorted), not_ported: count(entries, (x) => !isPorted(x)) };
}

const report = {
    generated_at: new Date().toISOString(),
    tests: { ...totals, foundation },
    registries,
    files: perFile,
};
fs.writeFileSync(path.join(repo, 'port', 'parity.json'), JSON.stringify(report, null, 1) + '\n');

// ---------------------------------------------------------------- table
const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : '-');
const pad = (s, n) => String(s).padEnd(n);
const padl = (s, n) => String(s).padStart(n);
const shown = perFile.filter((f) => args.has('--all') || f.ported > 0 || f.unmatched.length > 0);
if (shown.length) {
    console.log(`${pad('original test file', 62)} ${padl('cases', 6)} ${padl('ported', 7)} ${padl('pass', 6)} ${padl('fail', 6)} ${padl('miss', 6)}`);
    for (const f of shown) {
        console.log(`${pad(f.original, 62)} ${padl(f.expected, 6)} ${padl(f.ported, 7)} ${padl(f.passing, 6)} ${padl(f.failing, 6)} ${padl(f.missing, 6)}${f.unmatched.length ? `  (${f.unmatched.length} unmatched names)` : ''}`);
    }
    console.log('');
}
console.log(`Pest cases: ${totals.expected} | ported ${totals.ported} | passing ${totals.passing} (${pct(totals.passing, totals.expected)}) | failing ${totals.failing} | missing ${totals.missing}`);
console.log(`Files: ${totals.files} (${totals.files_complete} fully passing, ${totals.files - shown.filter((f) => f.ported > 0).length} untouched)`);
console.log(`Foundation tests (not ports of a Pest file): ${foundation.tests} in ${foundation.files} files, ${foundation.passing} passing, ${foundation.failing} failing`);
console.log('');
console.log(`${pad('registry', 22)} ${padl('total', 6)} ${padl('ported', 7)} ${padl('not ported', 11)}`);
for (const [k, v] of Object.entries(registries)) console.log(`${pad(k, 22)} ${padl(v.total, 6)} ${padl(v.ported, 7)} ${padl(v.not_ported, 11)}`);
console.log('\nWrote port/parity.json');
