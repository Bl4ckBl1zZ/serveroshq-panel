/**
 * Writes port/SWEEP.md from the sweep's results (port/screenshots/sweep/<edition>/results.json,
 * written by e2e/specs/sweep.spec.ts with SWEEP_ORACLE_URL set):
 *
 *   node --import tsx e2e/sweep/report.ts
 *
 * Status per visit: "fixed" when the sweep found a bug there that is fixed now (FIXED), "different"
 * when Next and Laravel still differ for a reason noted in DIFFERENT, otherwise "ok" when Next had
 * no problems, rendered the same component as Laravel and differs by less than OK_DIFF percent.
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const OK_DIFF = 0.5;

type Step = 'light' | 'dark' | 'dialog';
interface Shot {
    component: string | null;
    url: string;
    status: number | null;
    problems: string[];
    dark: boolean;
}
interface Result {
    slug: string;
    url: string;
    as: string;
    component: string;
    next: Partial<Record<Step, Shot>>;
    laravel: Partial<Record<Step, Shot>>;
    diff: Partial<Record<Step, number>>;
    onlyNext?: string[];
    onlyLaravel?: string[];
}

/** Bugs the sweep found and that are fixed (slug: what was wrong). */
export const FIXED: Record<string, string> = {
    'agent-task-show': 'the agent’s answer was missing (finding 3)',
    'integration-show-hetzner': 'the turned-down account stayed Connected, and New server was missing (findings 2 and 4)',
    'settings-security': 'the sign-in was missing from the account’s activity (finding 1)',
    'ws-settings-security': 'the sign-in was missing from the account’s activity (finding 1)',
};

/** Visits that still differ, and why (slug: reason). */
export const DIFFERENT: Record<string, string> = {};

/** Pixel differences that are not the port (slug: what moves). */
export const NOISE: Record<string, string> = {};

function load(edition: string): Record<string, Result> {
    const file = path.join(root, 'port/screenshots/sweep', edition, 'results.json');
    return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Result>) : {};
}

function pct(n: number | undefined): string {
    return n === undefined ? '-' : `${n.toFixed(2)}%`;
}

function nextProblems(r: Result): string[] {
    return Object.entries(r.next).flatMap(([step, shot]) => (shot?.problems ?? []).map((p) => `${step}: ${p}`));
}

function status(r: Result, edition: string): [string, string] {
    const key = `${edition}:${r.slug}`;
    const fixed = FIXED[key] ?? FIXED[r.slug];
    const different = DIFFERENT[key] ?? DIFFERENT[r.slug];
    const noise = NOISE[key] ?? NOISE[r.slug];
    // An error page logs its own 403/404 once: expected.
    // An error page logs its own 403/404 once; on cloud the status page previews load from https://localhost (no server there).
    const problems = nextProblems(r).filter((p) => !(r.component.startsWith('errors/') && /status of 40[34]/.test(p)) && !/https:\/\/localhost\/status\//.test(p));
    const max = Math.max(0, ...Object.values(r.diff).filter((d): d is number => d !== undefined));
    const sameComponent = Object.entries(r.next).every(([step, shot]) => !r.laravel[step as Step] || shot?.component === r.laravel[step as Step]?.component);
    const textDiff = [...(r.onlyNext ?? []), ...(r.onlyLaravel ?? [])].length > 0;
    if (different) return ['different', different];
    if (problems.length || !sameComponent) return ['different', problems.slice(0, 2).join('; ') || 'renders another component than Laravel'];
    if (textDiff && !noise) return ['different', `text only on Next: ${JSON.stringify(r.onlyNext ?? [])}; only on Laravel: ${JSON.stringify(r.onlyLaravel ?? [])}`];
    if (max >= OK_DIFF && !noise && !fixed) return ['different', 'pixels differ, not explained yet; see the image'];
    if (fixed) return ['fixed', fixed + (noise ? ` (${noise})` : '')];
    return ['ok', noise ?? ''];
}

export function report(): string {
    const lines: string[] = [];
    lines.push('# Browser sweep: Next port against the Laravel original');
    lines.push('');
    lines.push('Every page route of `port/manifest/pages.json` (66 pages; `Dashboard` has no route), every tab and the');
    lines.push('main dialogs, visited as the user each page is for, in light and dark, on Next (`next start`, production');
    lines.push('build) and on the Laravel oracle right after it. Written by `node --import tsx e2e/sweep/report.ts` from');
    lines.push('`port/screenshots/sweep/<edition>/results.json`; the side-by-side images (Next | Laravel | diff) are next to it.');
    lines.push('');
    lines.push('How to run it again: `e2e/specs/sweep.spec.ts` (header). The data is `e2e/sweepData.ts` plus');
    lines.push('`e2e/observabilityData.ts` on top of `npm run seed` and `e2e/fixtures.ts`. The oracle does not get its');
    lines.push('data from a PHP seeder: it serves a copy of the same SQLite file (same schema, same `APP_KEY`), and the');
    lines.push('spec writes the sweep rows into both files with one clock, so both apps show the same rows to the second.');
    lines.push('');
    lines.push('Diff is the share of pixels that differ over the full page (the shorter page padded), light / dark / dialog.');
    lines.push('Status: **ok** (same page and text, under 0.5% of pixels apart; the largest left is 0.15%, font antialiasing), **fixed** (the sweep found a bug here, fixed and covered),');
    lines.push('**different** (still differs, with why).');
    lines.push('');
    for (const edition of ['self-hosted', 'cloud']) {
        const results = load(edition);
        const rows = Object.values(results);
        if (!rows.length) continue;
        const counts = { ok: 0, fixed: 0, different: 0 } as Record<string, number>;
        const table: string[] = [];
        for (const r of rows) {
            const [s, why] = status(r, edition);
            counts[s]++;
            table.push(`| ${r.slug} | \`${r.component}\` | ${r.as} | ${pct(r.diff.light)} / ${pct(r.diff.dark)}${r.diff.dialog !== undefined ? ` / ${pct(r.diff.dialog)}` : ''} | ${s} | ${why.replace(/\|/g, '\\|')} |`);
        }
        lines.push(`## ${edition === 'cloud' ? 'Cloud edition' : 'Self-hosted edition'}`);
        lines.push('');
        lines.push(`${rows.length} visits: ${counts.ok} ok, ${counts.fixed} fixed, ${counts.different} different.`);
        lines.push('');
        lines.push('| Visit | Page | As | Diff | Status | Notes |');
        lines.push('|---|---|---|---|---|---|');
        lines.push(...table);
        lines.push('');
    }
    return lines.join('\n');
}


/** The findings, written by hand: what the sweep found, what was fixed and how it is covered. */
const FINDINGS = `## What the sweep found

Bugs on Next, all fixed:

1. **Sign-ins recorded nothing, and the language picked while signed out was lost** (production build
   only). \`next build\` gives each route bundle (the proxy that renders pages, \`/dispatch\`) its own
   copy of \`src/server\`, while the container, the Event facade and the auth event dispatcher live on
   \`globalThis\`. The listeners one copy registered ran inside requests another copy served: their
   \`scoped('request')\` read the other copy's AsyncLocalStorage (null), and \`event.user instanceof
   User\` compared two copies of the class. Laravel writes a \`signin\` account event (shown on
   settings/Security) and keeps the \`locale\` cookie on the account; Next did neither.
   Fixed in \`src/server/context.ts\` (one request store per process, on \`globalThis\`), the other
   AsyncLocalStorage stores (\`db/index.ts\`, \`db/connections.ts\`, \`support/DaemonJobQueue.ts\`,
   \`support/Deploys/AppNodes.ts\`, \`support/Pulse/Pulse.ts\`) and \`orm/Model.ts\`
   (\`Symbol.hasInstance\`: a model of the same PHP class from another copy counts).
   Covered by \`tests/Unit/Framework/BundleCopies.test.ts\` (a second copy of the modules) and the
   sweep's write flow "signing in keeps the language picked while signed out", which also checks the
   account event.
2. **An integration account whose token the provider turns down stayed "Connected"** (production
   build only). The account page's server list (a deferred prop) gets the error from the provider,
   which lives in the shared container and can be another copy's; \`CloudServers::sync\` checked
   \`instanceof IntegrationFailed\` against its own copy, missed, and never ran \`failed()\`. Laravel
   marks the account failing with the error. Fixed in
   \`src/server/support/Integrations/IntegrationFailed.ts\` (\`Symbol.hasInstance\` by PHP class) and
   \`Servers/CloudServers.ts\` (a static import). Covered by \`BundleCopies.test.ts\` and the sweep's
   write flow "an account page whose token the provider turns down marks the account failing".
   \`tests/Feature/Sweep/IntegrationShowServers.test.ts\` checks the same behaviour in Vitest,
   where there is one copy of the code: it passed before the fix too, so it is behaviour coverage,
   not the regression test.
3. **A coding agent's answer was missing on the task page** (\`workspace/AgentTaskShow\`).
   \`renderMarkdown\` needs the DOM (DOMPurify) and returns \`''\` on the server; React keeps the server
   HTML of a \`dangerouslySetInnerHTML\` element on hydration, so the summary never appeared. Fixed in
   \`src/ui/pages/workspace/AgentTaskShow.tsx\` (rendered once mounted). Covered by the sweep's visit
   \`agent-task-show\` (it checks the summary text).
4. **"New server" was missing on an integration account page loaded in full** (production build
   only). \`Capability\` cases are objects compared with \`===\`; the provider in the shared container
   listed its copy's cases, the page render asked with its own, and \`can(CreateServers)\` said no.
   An Inertia visit went to the copy that had registered the providers, so only a full page load
   showed it. Fixed in \`src/server/support/Integrations/Capability.ts\` (one set of cases per process,
   on \`globalThis\`). Covered by \`BundleCopies.test.ts\` and the sweep's visit
   \`integration-show-hetzner\` (its text must match Laravel's).

Both apps answer the same way where the seed first guessed wrong (refusals are 403, not 404; a
member may read settings/API). The Laravel app answers 500 on a machine policy whose \`applies_to\`
rules lack \`field\` (\`MachinePolicy.php:125\`); Next shows the page. The seed writes valid rules, so
neither shows it.
Both refuse to save a fleet status page that lists machine monitors (the form takes workspace
monitors only), which is what \`e2e/observabilityData.ts\` seeds; the status page flow clears that
list first and puts it back after.

## Write flows (Next only)

Each creates, changes and deletes through the UI and checks the database and the page: tags
(create, rename, delete), a project (create, delete), an API key (make, revoke), an invitation (send,
revoke), a machine policy (create, delete), a monitor (add, delete), the account name (change, keep,
change back), a machine name, the workspace name, the status page title (saved on cloud; on
self-hosted without a license the save is refused with Laravel's message and nothing changes), a workflow from scratch
(create, delete), the Hetzner account check, and the locale on sign-in. Pages with no write flow in
the sweep (their writes need a daemon, a provider or a paid package to answer): machine tabs
(services, files, terminal, firewall, updates, backups), service tabs, backups, fixes, agents,
integrations, imports, Slack link, SSH approval, code pages, security settings, domains, theme,
log storage, GitHub app, license, MCP, welcome, install, the auth pages.

## How it ran

- Next: \`next build\` (into \`.next-sweep\`) and \`next start\`; Laravel: PHP's server in the oracle
  container (\`port/oracle/run.sh\` image), each on its own copy of one SQLite file. Self-hosted on
  3451/3452, cloud on 3453/3454 (\`DASHBOARD_DOMAIN=localhost\`), the installer on an empty migrated
  database on 3455/3456. Both with \`SERVEROS_AGENTS=true\`, \`DAEMON_INSTALL_READY=true\` and no AI
  key. The online machines are touched before every visit, so they stay online.
- Users: the owner (test@example.com), a workspace admin, a member, a member with a custom role, a
  site admin (staff), an unverified user, a user waiting on a join request, an invited user, a new
  user before the welcome steps, a member of a workspace that asks for Google sign-in, and a
  user with two-factor sign-in (all from \`e2e/sweepData.ts\`).
- In \`npm run e2e\` (no oracle, the shared e2e server) the sweep runs the same visits on Next
  only. That server has neither \`SERVEROS_AGENTS\` nor \`DAEMON_INSTALL_READY\`, so the agents
  pages are checked for the 404 they answer then and the connect dialog's 503 is allowed (Laravel
  answers the same). Next's requests for the assistant's model list (rate limited to 30 a minute
  per user) are held to 24 a minute, and the sweep waits the window out at the end, so the specs
  after it are not refused.
- Pixel diffs are over the whole page: the viewport grows to the scrolling container's height (up
  to 4000 px) before the shot. The text of both pages is compared too, with ports, client
  addresses, clock readings and running durations ("for 34 minutes") taken out; any line only one app shows fails the visit.
`;

if (process.argv[1]?.endsWith('report.ts')) {
    fs.writeFileSync(path.join(root, 'port/SWEEP.md'), report() + '\n' + FINDINGS);
    console.log('Wrote port/SWEEP.md');
}
