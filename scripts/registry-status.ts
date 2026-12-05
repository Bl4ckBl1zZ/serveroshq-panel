/**
 * Emits what is ported, by registry markers, for port/scripts/parity.mjs:
 *   routes (handler resolves and isn't notPorted), middleware (registered, not notPorted),
 *   pages (React page module exists), models, jobs, commands, schedule entries, MCP tools,
 *   listeners, mailables, notifications (module exists and isn't marked notPorted).
 * Usage: npx tsx scripts/registry-status.ts [out.json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyTestEnv } from '../tests/harness/env';

applyTestEnv();

// A flag is not an output path (`--help` once wrote the report to a file named --help).
if (process.argv[2]?.startsWith('-')) {
    console.log('Usage: npx tsx scripts/registry-status.ts [out.json]');
    process.exit(0);
}

const root = path.resolve(import.meta.dirname, '..');
const manifest = path.resolve(root, 'port', 'manifest');
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(manifest, f), 'utf8'));
const exists = (rel: string) => ['.ts', '.tsx'].some((ext) => fs.existsSync(path.join(root, rel + ext)));
const basename = (php: string) => php.split('\\').pop() as string;

async function moduleStatus(rel: string, exportName?: string): Promise<'ported' | 'not_ported' | 'missing'> {
    if (!exists(rel)) return 'missing';
    const { isNotPorted } = await import('../src/server/http/types');
    try {
        // A file URL with the extension: the ESM loader rejects a bare `D:\...` path on Windows.
        const file = ['.ts', '.tsx'].map((ext) => path.join(root, rel + ext)).find((f) => fs.existsSync(f))!;
        const mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
        const values = exportName ? [mod[exportName]] : Object.values(mod);
        if (exportName && values[0] === undefined) return 'not_ported';
        // Marked when the export, or any static or instance method of an exported class, is notPorted(...).
        const members = (v: unknown): unknown[] => {
            if (typeof v !== 'function') return [];
            const proto = (v as { prototype?: object }).prototype ?? {};
            const read = (o: object) => Object.getOwnPropertyNames(o).map((k) => Object.getOwnPropertyDescriptor(o, k)?.value);
            return [...read(v), ...read(proto)];
        };
        const marked = values.some((v) => isNotPorted(v) || members(v).some((m) => isNotPorted(m)));
        return marked ? 'not_ported' : 'ported';
    } catch (e) {
        return (e as Error).message.includes('Cannot find module') ? 'missing' : 'not_ported';
    }
}

async function main() {
    const out: Record<string, unknown> = {};

    // Routes
    const { routeDefs } = await import('../src/server/http/routes.generated');
    const { isRoutePorted } = await import('../src/server/http/handlers');
    const routes: { method: string; uri: string; name: string | null; action: string; ported: boolean }[] = [];
    for (const def of routeDefs) routes.push({ method: def.methods.join('|'), uri: def.uri, name: def.name, action: def.action, ported: await isRoutePorted(def) });
    out.routes = routes;

    // Middleware actually used by routes + global
    const { resolveMiddleware, GLOBAL_MIDDLEWARE } = await import('../src/server/http/middleware');
    const { isNotPorted } = await import('../src/server/http/types');
    const names = new Set<string>(GLOBAL_MIDDLEWARE);
    for (const def of routeDefs) for (const m of def.middlewareResolved) names.add(m.split(':')[0]);
    out.middleware = [...names].sort().map((name) => ({ name, ported: !isNotPorted(resolveMiddleware(name)) }));

    // Pages
    const pages: { component: string }[] = read('pages.json').pages;
    out.pages = pages.map((p) => ({ component: p.component, ported: exists(`src/ui/pages/${p.component}`) }));

    // Models
    const models: { class: string }[] = read('models.json');
    out.models = await Promise.all(models.map(async (m) => ({ class: m.class, status: await moduleStatus(`src/server/models/${basename(m.class)}`) })));

    // Jobs
    const jobs: { class: string }[] = read('jobs.json');
    out.jobs = await Promise.all(jobs.map(async (j) => ({ class: j.class, status: await moduleStatus(`src/server/jobs/${basename(j.class)}`) })));

    // Commands
    const commands: { name: string; class: string }[] = read('commands.json');
    out.commands = await Promise.all(
        commands.map(async (c) => ({
            name: c.name,
            class: c.class,
            status: c.class && c.class !== 'Closure' && c.class.startsWith('App\\') ? await moduleStatus(`src/server/console/commands/${basename(c.class)}`, 'handle') : 'n/a',
        })),
    );

    // Schedule entries (per edition), resolved through the scheduler's registry when it exists.
    const schedule = read('schedule.json').by_edition as Record<string, { command: string | null; description: string; expression: string }[]>;
    let scheduleStatus: ((entry: { command: string | null; description: string }) => Promise<boolean>) | null = null;
    try {
        const mod = (await import('../src/server/console/schedule')) as { isEntryPorted?: (e: { command: string | null; description: string }) => Promise<boolean> | boolean };
        if (mod.isEntryPorted) scheduleStatus = async (e) => Boolean(await mod.isEntryPorted!(e));
    } catch {
        scheduleStatus = null;
    }
    const sched: Record<string, unknown[]> = {};
    for (const [edition, entries] of Object.entries(schedule)) {
        sched[edition] = await Promise.all(entries.map(async (e) => ({ command: e.command, description: e.description, expression: e.expression, ported: scheduleStatus ? await scheduleStatus(e) : false })));
    }
    out.schedule = sched;

    // MCP tools: App\Mcp\Tools\Workspace\GetWorkspace -> src/server/mcp/tools/Workspace/GetWorkspace.ts
    const tools: { name: string; class: string }[] = read('mcp_tools.json');
    out.mcp_tools = await Promise.all(
        tools.map(async (t) => ({ name: t.name, class: t.class, status: await moduleStatus(`src/server/mcp/tools/${t.class.replace(/^App\\Mcp\\Tools\\/, '').replace(/\\/g, '/')}`) })),
    );

    // Listeners, mailables, notifications
    const events = read('events.json');
    out.listeners = await Promise.all((events.listener_classes as { class: string }[]).map(async (l) => ({ class: l.class, status: await moduleStatus(`src/server/listeners/${basename(l.class)}`) })));
    const mail = read('mail.json');
    out.mailables = await Promise.all((mail.mailables as { class: string }[]).map(async (m) => ({ class: m.class, status: await moduleStatus(`src/server/mail/${basename(m.class)}`) })));
    out.notifications = await Promise.all((mail.notifications as { class: string }[]).map(async (n) => ({ class: n.class, status: await moduleStatus(`src/server/notifications/${basename(n.class)}`) })));

    const target = process.argv[2] ?? path.resolve(root, 'port', 'registry-status.json');
    fs.writeFileSync(target, JSON.stringify(out, null, 1) + '\n');
    console.log(`registry status -> ${path.relative(process.cwd(), target)}`);
    process.exit(0);
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
