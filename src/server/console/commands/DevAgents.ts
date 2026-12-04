/**
 * app/Console/Dev/DevAgents.php: `dev:agents` (dev only). Fills the Agents page with made-up
 * tasks in every state, so its screens can be worked on without a machine running agents.
 */
import crypto from 'node:crypto';
import { Command, type CommandContext } from '@/server/console/Command';
import { phpJsonEncode } from '@/server/http/inertia';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { AgentTask } from '@/server/models/AgentTask';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import { Workspace } from '@/server/models/Workspace';
import type { Builder } from '@/server/orm/Builder';
import type { Model } from '@/server/orm/Model';
import { AgentContext } from '@/server/support/Agents/AgentContext';
import { AgentTasks } from '@/server/support/Agents/AgentTasks';
import { AgentSpec } from '@/server/support/Workflows/AgentSpec';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';

type Row = Record<string, unknown>;

export const signature = `dev:agents
        {workspace=serveros-hq : The slug of the workspace to fill}
        {--clear : Remove the demo tasks instead}`;

export const description = 'Add or remove demo agent tasks on a local workspace';

const MARK = '[demo] ';

const DEMO_JOB = 'dev-agents-demo';

const DEMO_PROJECT = 'Shop (demo)';

/** [state, pr, summary, stat, startedAgo, finishedAgo, error?, follow?] */
type AgentDemo = [string, string | null, string, string | null, number, number | null, (string | null)?, { notes: string; after: number }?];

const withoutNulls = (row: Row): Row => Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null && v !== undefined));

export async function handle(cmd: CommandContext): Promise<number> {
    const workspace = (await Workspace.query().where('slug', cmd.argument('workspace')).first()) as Workspace | null;
    if (workspace === null) {
        cmd.error('No workspace with that slug.');

        return Command.FAILURE;
    }

    const old = (await AgentTask.query()
        .where('workspace_id', workspace.id)
        .whereHas('workflow', (q: Builder<Model>) => q.where('description', 'like', MARK + '%'))
        .get()) as AgentTask[];
    for (const task of old) {
        const workflow = (await task.related<Workflow>('workflow')) as Workflow | null;
        await DaemonJob.query()
            .whereIn('workflow_run_id', (await task.runs().pluck('id')) as unknown[])
            .delete();
        await task.delete();
        await workflow?.delete();
    }
    await DaemonJob.query().whereIn('machine_id', workspace.machines().select('id') as unknown as Builder<Model>).where('workflow_node', DEMO_JOB).delete();
    for (const project of (await workspace.projects().where('name', DEMO_PROJECT).get()) as Project[]) {
        await project.delete();
    }
    if (cmd.option('clear')) {
        cmd.info(`Removed ${old.length} demo tasks.`);

        return Command.SUCCESS;
    }

    const machine = (await workspace.machines().orderBy('id').first()) as Machine | null;
    const user = (await workspace.related<User>('owner')) as User | null;
    if (machine === null || user === null) {
        cmd.error('The workspace needs a machine and an owner.');

        return Command.FAILURE;
    }

    // acme/shop already runs on the machine, so a merged change can deploy there,
    // and a project builds a preview of every pull request.
    await job(machine, user, 'deploy', 'shop', 'succeeded', { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', branch: 'main', commit: 'c'.repeat(40) }, [], 3 * 86400);
    const project = (await workspace.projects().create({ name: DEMO_PROJECT })) as Project;
    await project.forceFill({ previews: { enabled: true, repo: 'acme/shop', machine_id: machine.id, domain: 'preview.acme.test', limit: 3, user_id: user.id } }).save();
    const production = await project.production();
    await new ProjectNode().forceFill({ project_id: project.id, environment_id: production.id, machine_id: machine.id, name: 'shop', kind: 'app' }).save();
    await new ProjectEnvironment().forceFill({ project_id: project.id, name: 'PR #412', position: 1, source_id: production.id, pull_request: 412 }).save();

    const summary =
        "The total was computed before the coupon's percentage was applied, so the discount came off the pre-tax amount.\n\n- Moved the discount into `Cart::subtotal()` so tax is worked out on the discounted price.\n- Added a test for a 20% coupon on a taxed cart.\n\nCheck the receipt email: it reads the old `discount_total` field, which still exists.";
    const other = 'Applied the coupon in `CheckoutController` instead of the cart.\n\n- Smaller change, but the cart page still shows the old total until checkout.\n- Added one test.';

    const [, runs] = await task(
        workspace,
        machine,
        'Coupon total is wrong at checkout',
        'The checkout page shows the wrong total when a coupon is applied. Find out why and fix it. Add a test.',
        'acme/shop',
        [
            ['succeeded', 'https://github.com/acme/shop/pull/412', summary, '+48 -12, 3 files', 38 * 60, 31 * 60],
            ['succeeded', 'https://github.com/acme/shop/pull/413', other, '+19 -4, 2 files', 37 * 60, 33 * 60],
            ['failed', null, '', null, 36 * 60, 20 * 60, "The check failed after the agent's change, so no pull request was opened."],
            [
                'succeeded',
                'https://github.com/acme/shop/pull/415',
                "Kept `discount_total` and now fill it from the cart, so the receipt email shows the right discount again.\n\n- `Order::fromCart()` copies the cart's discount into `discount_total`.\n- Extended the coupon test to check the receipt.",
                '+9 -2, 2 files',
                15 * 60,
                11 * 60,
                null,
                { notes: 'Keep the old discount_total field working for the receipt email, and check the receipt in the test.', after: 0 },
            ],
        ],
        user,
    );
    // The follow-up was merged and is live.
    const deploy = await job(
        machine,
        user,
        'deploy',
        'shop',
        'succeeded',
        { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', branch: 'main', commit: 'd'.repeat(40) },
        ['Building shop', 'Starting shop', 'shop is answering'],
        6 * 60,
    );
    const last = (await WorkflowRun.query().findOrFail(runs[3])) as WorkflowRun;
    const lastSteps = last.steps as Row;
    await last
        .forceFill({
            steps: {
                ...lastSteps,
                [AgentTasks.NODE]: {
                    ...(lastSteps[AgentTasks.NODE] as Row),
                    merged: { sha: 'd'.repeat(40), at: now().subMinutes(8).getTimestamp(), by: user.name },
                    deployJob: deploy.id,
                },
            },
        })
        .save();
    for (const [number, state] of Object.entries({ '412': 'open', '413': 'open', '415': 'merged' })) {
        await Cache.forever(AgentTasks.pullKey(workspace.id, `https://github.com/acme/shop/pull/${number}`), {
            state,
            merged: state === 'merged',
            mergeSha: state === 'merged' ? 'd'.repeat(40) : null,
            headSha: 'e'.repeat(40),
        });
    }

    await task(
        workspace,
        machine,
        'Update dependencies',
        'Update dependencies with patch and minor releases only, fix anything that breaks, and keep the change small.',
        'acme/api',
        [['running', null, '', null, 4 * 60, null]],
        user,
    );

    // Two working, one waiting for room on the machine.
    const [billing] = await task(
        workspace,
        machine,
        'Add tests for the billing module',
        'Add tests for app/Billing, which has none. Start with the parts most likely to break.',
        'acme/api',
        [
            ['running', null, '', null, 9 * 60, null],
            ['running', null, '', null, 9 * 60, null],
        ],
        user,
    );
    await billing.queued().create({ user_id: user.id, turn: 'first', quiet: false });
    await billing.forceFill({ agents: 3 }).save();

    // Started from a failed deploy, with its log.
    const failed = await job(
        machine,
        user,
        'deploy',
        'api',
        'failed',
        { type: 'deploy', service: 'api', repo: 'https://github.com/acme/api', branch: 'main', commit: 'f'.repeat(40) },
        ['npm ci', 'npm run build', "src/billing/invoice.ts(42,7): error TS2322: Type 'string' is not assignable to type 'number'.", 'The build failed.'],
        22 * 60,
    );
    const context = (await AgentContext.resolve(workspace, `job:${failed.id}`)) as Row | null;
    await task(
        workspace,
        machine,
        'The deploy of api failed',
        String(context?.prompt ?? 'Fix the failed deploy.'),
        'acme/api',
        [
            [
                'succeeded',
                'https://github.com/acme/api/pull/88',
                'The build broke on a type error: `Invoice.total` is typed as a number, but `formatTotal()` now returns a string.\n\n- `formatTotal()` returns the number again; the view formats it.\n- `npm run build` passes.',
                '+3 -3, 2 files',
                21 * 60,
                17 * 60,
            ],
        ],
        user,
        true,
        context === null ? {} : { context: Object.fromEntries(Object.entries(context).filter(([k]) => ['ref', 'kind', 'label', 'text'].includes(k))) },
    );
    await Cache.forever(AgentTasks.pullKey(workspace.id, 'https://github.com/acme/api/pull/88'), { state: 'open', merged: false, mergeSha: null, headSha: 'e'.repeat(40) });

    // Booked for tonight, while the machine is quiet.
    const [tonight] = await task(
        workspace,
        machine,
        'Upgrade to Laravel 13',
        'Upgrade the app to Laravel 13. Follow the upgrade guide, fix what breaks, and keep the tests passing.',
        'acme/shop',
        [],
        user,
    );
    for (let i = 1; i <= 2; i++) {
        await tonight.queued().create({ user_id: user.id, turn: 'tonight', not_before: AgentTasks.tonight(machine), quiet: true });
    }
    await tonight.forceFill({ agents: 2 }).save();

    // OpenCode on a model on the machine itself: nothing left it.
    await task(
        workspace,
        machine,
        'Explain the payment flow',
        'Explain how a payment moves through this app, from the checkout form to the webhook that marks the order paid. Change nothing.',
        'acme/shop',
        [
            [
                'succeeded',
                null,
                'A payment goes through four places:\n\n1. `CheckoutController@store` creates the order as `pending` and a payment intent.\n2. The browser confirms the intent with the provider.\n3. `PaymentWebhookController` gets `payment.succeeded` and calls `MarkOrderPaid`.\n4. `MarkOrderPaid` sets the order `paid` and sends the receipt.\n\nIf the webhook never arrives, the order stays `pending`; nothing retries it.',
                null,
                2 * 3600,
                2 * 3600 - 9 * 60,
            ],
        ],
        user,
        false,
        { agent: 'opencode', model: 'ollama/qwen3-coder:30b' },
    );

    await task(
        workspace,
        machine,
        'Review the auth code',
        'Review the login and session code for security problems. Change nothing. List the most important findings first.',
        'acme/shop',
        [
            [
                'succeeded',
                null,
                "Three things worth a look:\n\n1. **Session fixation**: `LoginController@store` doesn't regenerate the session id after login.\n2. Password reset tokens never expire (`config/auth.php`, `expire` is `0`).\n3. The remember-me cookie isn't marked `secure`.\n\nNothing else stood out.",
                null,
                3 * 3600,
                3 * 3600 - 14 * 60,
            ],
        ],
        user,
        false,
    );

    await task(
        workspace,
        machine,
        'Fix the flaky upload test',
        'tests/Feature/UploadTest.php fails about one run in five on CI. Find out why and make it reliable.',
        'acme/shop',
        [
            [
                'failed',
                null,
                '',
                null,
                26 * 3600,
                26 * 3600 - 6 * 60,
                "Couldn't clone acme/shop at main. If it's private, connect it with ServerOS's GitHub App, or set GH_TOKEN on the agent's service.",
            ],
        ],
        user,
    );

    cmd.info(
        `Added 8 demo tasks to ${workspace.name} on ${machine.name}, with a demo project for previews. Remove them with \`npm run artisan -- dev:agents ${workspace.slug} --clear\`.`,
    );

    return Command.SUCCESS;
}

async function job(machine: Machine, user: User, kind: string, service: string, state: string, spec: Row, log: string[], ago: number): Promise<DaemonJob> {
    return (await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: user.id,
        kind,
        command: { job: spec },
        service,
        state,
        log,
        error: state === 'failed' ? { message: 'The build failed.' } : null,
        workflow_node: DEMO_JOB,
        finished_at: now().subSeconds(ago),
        created_at: now().subSeconds(ago + 120),
        updated_at: now().subSeconds(ago),
    })) as DaemonJob;
}

async function task(
    workspace: Workspace,
    machine: Machine,
    title: string,
    prompt: string,
    repo: string,
    agents: AgentDemo[],
    user: User,
    pullRequest = true,
    extra: { agent?: string; model?: string; context?: Row } = {},
): Promise<[AgentTask, number[]]> {
    const service = 'docker:coding-agent';
    const agentKind = extra.agent ?? 'claude';
    const model = extra.model ?? null;
    const agentName = AgentSpec.AGENTS[agentKind]!;
    const usedModel = model ?? 'claude-sonnet-4-5';
    const graph = WorkflowSteps.clean({
        nodes: [
            { id: 'trigger', kind: 'trigger', x: -200, y: 0, title: 'From the Agents page', description: '', rules: { event: 'manual' } },
            {
                id: AgentTasks.NODE,
                kind: 'agent',
                x: -200,
                y: 200,
                title,
                description: '',
                rules: withoutNulls({
                    machine_id: machine.id,
                    service,
                    agent: agentKind,
                    model,
                    prompt,
                    repo,
                    branch: '{{data.base}}',
                    pull_request: pullRequest,
                    pr_title: title,
                    minutes: 20,
                }),
            },
        ],
        edges: [{ id: 'e1', source: 'trigger', port: 'out', target: AgentTasks.NODE }],
    });

    const workflow = (await workspace.workflows().create({
        name: `Agent task: ${title}`,
        description: MARK + 'made by dev:agents',
        graph,
        trigger: 'manual',
        run_as: user.id,
        enabled: false,
        internal: true,
    })) as Workflow;
    const oldest = Math.max(60, ...agents.map((a) => a[4]));
    const agentTask = new AgentTask().fill({
        user_id: user.id,
        workflow_id: workflow.id,
        machine_id: machine.id,
        service,
        title,
        prompt,
        agent: agentKind,
        model,
        repo,
        branch: 'main',
        pull_request: pullRequest,
        agents: Math.max(1, agents.length),
        context: extra.context ?? null,
    });
    agentTask.workspace_id = workspace.id;
    agentTask.created_at = now().subSeconds(oldest);
    agentTask.updated_at = now().subSeconds(Math.min(Number.MAX_SAFE_INTEGER, 60, ...agents.map((a) => a[5] ?? 0)));
    await agentTask.save();

    const runIds: number[] = [];
    for (const [i, agent] of agents.entries()) {
        const [state, pr, summary, stat, startedAgo, finishedAgo] = agent;
        const error = agent[6] ?? null;
        const follow = agent[7] ?? null;
        const after = follow !== null ? (runIds[follow.after] ?? null) : null;
        const started = now().subSeconds(startedAgo);
        const finished = finishedAgo === null ? null : now().subSeconds(finishedAgo);
        const step = withoutNulls({
            state,
            startedAt: started.getTimestamp(),
            finishedAt: finished?.getTimestamp() ?? null,
            message:
                state === 'running'
                    ? `${agentName} is working in coding-agent on ${machine.name}, for up to 20 min`
                    : state === 'failed'
                      ? error
                      : pr !== null
                        ? `Opened ${pr} (${agentName}, ${usedModel})`
                        : `The agent finished (${agentName}, ${usedModel})`,
            summary: summary !== '' ? summary : null,
            pr,
            model: state === 'running' ? null : usedModel,
        });
        const run = (await workflow.runs().create({
            user_id: user.id,
            state,
            trigger: {
                kind: AgentTasks.TRIGGER,
                summary: follow !== null ? `Follow-up by ${user.name}` : `Started by ${user.name}`,
                data: withoutNulls({
                    task: agentTask.id,
                    attempt: i + 1,
                    turn: follow !== null ? `follow-${i}` : 'first',
                    by: user.name,
                    after,
                    notes: follow?.notes ?? null,
                    previous: follow !== null ? { state: 'succeeded' } : null,
                    base: after !== null ? `serveros/agent-${after}-agent` : 'main',
                }),
            },
            graph,
            steps: { trigger: { state: 'succeeded', startedAt: started.getTimestamp(), finishedAt: started.getTimestamp() }, [AgentTasks.NODE]: step },
            frontier: [],
            logs: [],
            started_at: started,
            finished_at: finished,
        })) as WorkflowRun;

        runIds[i] = run.id;
        if (pr !== null) {
            await Cache.forever(AgentTasks.filesKey(workspace.id, pr), files(pr));
        }

        const local = String(model ?? '').startsWith('ollama/');
        const log = [
            `Cloning ${repo} at main`,
            'Setting up: npm ci',
            local ? `Running ${agentName} on ${model}, on this machine, for up to 20 minutes` : `Running ${agentName} for up to 20 minutes`,
        ];
        log.push(...steps(title, state, i));
        if (state !== 'running') {
            log.push(AgentSpec.MODEL + ' ' + usedModel);
            if (!local) {
                log.push(AgentSpec.COST + ' ' + (0.08 + (startedAgo % 97) / 100).toFixed(4));
            }
        }
        if (stat !== null) {
            log.push(AgentSpec.STAT + ' ' + stat);
        }
        if (pr !== null) {
            log.push(AgentSpec.PR + ' ' + pr);
        }
        if (error !== null) {
            log.push(AgentSpec.ERROR + ' ' + error);
        }
        if (summary !== '') {
            log.push(AgentSpec.SUMMARY);
            log.push(...summary.split('\n'));
        }
        await DaemonJob.query().create({
            id: crypto.randomUUID(),
            machine_id: machine.id,
            user_id: user.id,
            kind: 'service_exec',
            command: { job: { type: 'service_exec', service } },
            service,
            state: state === 'running' ? 'running' : state === 'failed' ? 'failed' : 'succeeded',
            log,
            workflow_run_id: run.id,
            workflow_node: AgentTasks.NODE,
            finished_at: finished,
            created_at: started,
            updated_at: finished ?? now(),
        });
    }

    return [agentTask, runIds];
}

/**
 * The step lines an agent would have printed, so the activity feed has
 * something real-looking to show.
 */
function steps(title: string, state: string, i: number): string[] {
    const plan = (todos: [string, string][]) => ({ k: 'plan', todos: todos.map(([t, s]) => ({ t, s })) });
    const done = state !== 'running';
    let script: Row[];
    if (title.startsWith('Coupon')) {
        script = [
            { k: 'note', t: 'I’ll start with where the checkout total is worked out.' },
            { k: 'find', t: 'app/**/Cart*.php' },
            { k: 'read', t: 'app/Cart/Cart.php' },
            { k: 'read', t: 'app/Http/Controllers/CheckoutController.php' },
            { k: 'read', t: 'app/Models/Coupon.php' },
            { k: 'search', t: 'amountOff(' },
            plan([
                ['Find where the discount is applied', 'completed'],
                ['Apply it before tax', done ? 'completed' : 'in_progress'],
                ['Add a test for a taxed cart', done ? 'completed' : 'pending'],
            ]),
            { k: 'note', t: 'The discount comes off after tax, so a 20% coupon takes 20% of the tax too. Moving it into the subtotal.' },
            { k: 'edit', t: i === 1 ? 'app/Http/Controllers/CheckoutController.php' : 'app/Cart/Cart.php' },
            { k: 'write', t: 'tests/Feature/CouponTotalTest.php' },
            { k: 'run', t: 'php artisan test --filter=Coupon', d: 'Run the coupon tests' },
            { k: 'note', t: 'All 6 coupon tests pass.' },
        ];
    } else if (title.startsWith('Add tests')) {
        script = [
            { k: 'find', t: 'app/Billing/**/*.php' },
            { k: 'read', t: 'app/Billing/Invoice.php' },
            { k: 'read', t: 'app/Billing/Proration.php' },
            { k: 'read', t: 'app/Billing/TaxRates.php' },
            plan([
                ['Test proration across a plan change', 'completed'],
                ['Test tax rates by country', 'in_progress'],
                ['Test refunds of partial periods', 'pending'],
                ['Run the whole suite', 'pending'],
            ]),
            { k: 'write', t: 'tests/Unit/Billing/ProrationTest.php' },
            { k: 'run', t: 'vendor/bin/pest tests/Unit/Billing', d: 'Run the new billing tests' },
            { k: 'note', t: 'Proration is covered. Now the tax rates, which have a few edge cases around reverse charge.' },
            { k: 'write', t: 'tests/Unit/Billing/TaxRatesTest.php' },
        ];
    } else if (title.startsWith('Update dependencies')) {
        script = [
            { k: 'read', t: 'package.json' },
            { k: 'run', t: 'npm outdated', d: 'See what has newer releases' },
            plan([
                ['Update patch and minor releases', 'in_progress'],
                ['Fix what breaks', 'pending'],
                ['Run the build and tests', 'pending'],
            ]),
            { k: 'run', t: 'npm update', d: 'Update within the allowed ranges' },
        ];
    } else if (title.startsWith('The deploy of api')) {
        script = [
            { k: 'note', t: 'The build log ends on a type error in the billing code.' },
            { k: 'read', t: 'src/billing/format.ts' },
            { k: 'read', t: 'src/billing/InvoiceView.tsx' },
            { k: 'edit', t: 'src/billing/format.ts' },
            { k: 'edit', t: 'src/billing/InvoiceView.tsx' },
            { k: 'run', t: 'npm run build', d: 'Check the build passes' },
        ];
    } else if (title.startsWith('Explain the payment flow')) {
        script = [
            { k: 'search', t: 'payment.succeeded' },
            { k: 'read', t: 'app/Http/Controllers/CheckoutController.php' },
            { k: 'read', t: 'app/Http/Controllers/PaymentWebhookController.php' },
            { k: 'read', t: 'app/Actions/MarkOrderPaid.php' },
        ];
    } else {
        script = [
            { k: 'find', t: 'app/**/*.php' },
            { k: 'read', t: 'routes/web.php' },
            { k: 'read', t: 'app/Http/Controllers/Auth/LoginController.php' },
            { k: 'search', t: 'regenerate(' },
        ];
    }

    return script.map((step) => AgentSpec.STEP + ' ' + phpJsonEncode(step));
}

function files(pr: string): Row[] {
    const cart = `@@ -41,14 +41,20 @@ class Cart
     public function subtotal(): int
     {
-        return $this->lines->sum(fn (Line $line) => $line->price * $line->quantity);
+        $gross = $this->lines->sum(fn (Line $line) => $line->price * $line->quantity);
+
+        return $gross - $this->discount($gross);
     }
 
     public function total(): int
     {
-        $total = $this->subtotal() + $this->tax();
-
-        return $total - $this->coupon?->amountOff($total);
+        return $this->subtotal() + $this->tax();
+    }
+
+    private function discount(int $gross): int
+    {
+        return $this->coupon?->amountOff($gross) ?? 0;
     }`;
    const test = `@@ -0,0 +1,18 @@
+<?php
+
+use App\\Cart\\Cart;
+use App\\Models\\Coupon;
+
+test('a percentage coupon comes off before tax', function () {
+    $cart = Cart::make()->add(price: 10_00, quantity: 2);
+    $cart->apply(Coupon::percent(20));
+
+    expect($cart->subtotal())->toBe(16_00)
+        ->and($cart->tax())->toBe(3_20)
+        ->and($cart->total())->toBe(19_20);
+});`;
    const controller = `@@ -58,7 +58,9 @@ class CheckoutController
-        $total = $cart->total();
+        $total = $cart->coupon
+            ? $cart->total() - $cart->coupon->amountOff($cart->total())
+            : $cart->total();`;
    const order = `@@ -22,6 +22,7 @@ class Order
             'subtotal' => $cart->subtotal(),
             'tax' => $cart->tax(),
+            'discount_total' => $cart->discountTotal(),
             'total' => $cart->total(),`;

    if (pr.endsWith('/412')) {
        return [
            { path: 'app/Cart/Cart.php', status: 'modified', additions: 10, deletions: 4, patch: cart },
            { path: 'tests/Feature/CouponTotalTest.php', status: 'added', additions: 13, deletions: 0, patch: test },
            {
                path: 'resources/views/checkout/summary.blade.php',
                status: 'modified',
                additions: 2,
                deletions: 2,
                patch: '@@ -12,7 +12,7 @@\n-    <dd>{{ money($cart->total() - $cart->discount) }}</dd>\n+    <dd>{{ money($cart->total()) }}</dd>',
            },
        ];
    }
    if (pr.endsWith('/88')) {
        return [
            {
                path: 'src/billing/format.ts',
                status: 'modified',
                additions: 2,
                deletions: 2,
                patch: '@@ -8,6 +8,6 @@ export function formatTotal(invoice: Invoice) {\n-  return invoice.total.toFixed(2);\n+  return invoice.total;\n }',
            },
            {
                path: 'src/billing/InvoiceView.tsx',
                status: 'modified',
                additions: 1,
                deletions: 1,
                patch: '@@ -21,7 +21,7 @@\n-      <td>{formatTotal(invoice)}</td>\n+      <td>{formatTotal(invoice).toFixed(2)}</td>',
            },
        ];
    }
    if (pr.endsWith('/413')) {
        return [
            { path: 'app/Http/Controllers/CheckoutController.php', status: 'modified', additions: 3, deletions: 1, patch: controller },
            { path: 'tests/Feature/CheckoutTest.php', status: 'modified', additions: 16, deletions: 3, patch: null },
        ];
    }

    return [
        { path: 'app/Models/Order.php', status: 'modified', additions: 1, deletions: 0, patch: order },
        {
            path: 'tests/Feature/CouponTotalTest.php',
            status: 'modified',
            additions: 8,
            deletions: 2,
            patch: '@@ -13,4 +13,10 @@\n         ->and($cart->total())->toBe(19_20);\n+\n+    $order = Order::fromCart($cart);\n+    expect($order->discount_total)->toBe(4_00);',
        },
    ];
}
