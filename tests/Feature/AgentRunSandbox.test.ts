/**
 * tests/Feature/AgentRunSandboxTest.php
 *
 * On a daemon that can (DAEMON_AGENT_RUN_SINCE), each agent run gets a fresh container of
 * its own (the agent_run job): the daemon clones the repository outside it, and it reaches
 * only its model's API, GitHub, package registries and the hosts the person allowed. Older
 * daemons keep running agents in the Coding agent's shared container (service_exec).
 *
 * One difference from the original: the token the daemon clones with is added to the job's
 * checkout as it's sent, never stored in daemon_jobs (like the job's other secrets).
 */
import crypto, { generateKeyPairSync } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, withHeaders, withoutDefer, type AssertableInertia } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { Http, type Request as ClientRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { Activity } from '@/server/models/Activity';
import { AgentTask } from '@/server/models/AgentTask';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AgentSpec } from '@/server/support/Workflows/AgentSpec';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeEach(() => {
    config({
        'serveros.agents': true,
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
        'daemon.agent_run_since': '0.1.1-pre.60',
    });
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    config({
        'services.github_app': {
            id: '12345',
            slug: 'serveros',
            client_id: 'Iv1.abc',
            client_secret: 'shh',
            private_key: Buffer.from(pem).toString('base64'),
        },
    });
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        'api.github.com/app/installations/42/access_tokens': Http.response({ token: 'ghs_read_token' }),
        '*': Http.response('ok'),
    });
    Notification.fake();
    withoutDefer();
});

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const specOf = (job: DaemonJob) => (job.command as Row).job as Row;
/** The job as sent to the gateway, with the secrets that daemon_jobs never keeps. */
const sentJobOf = (job: DaemonJob): Row | undefined =>
    Http.recorded()
        .map(([r]) => r)
        .filter((r) => r.url().endsWith('/commands'))
        .map((r) => JSON.parse(r.body()) as Row)
        .find((body) => body.id === job.id)?.command.job;

async function sandboxWorkspace(daemon = '0.1.1-pre.60'): Promise<[Workspace, Machine]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await (await ownerOf(workspace)).forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'acme', account_type: 'Organization' });
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            daemon_version: daemon,
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [{ key: 'docker:agent1', name: 'coding-agent-agent-1', kind: 'app', manager: 'docker', status: 'running', ports: [], details: { managed: 'true' } }],
            },
        })
        .save();

    return [workspace, machine];
}

async function sandboxFlow(workspace: Workspace, machine: Machine, agent: Row = {}): Promise<Workflow> {
    const graph = WorkflowSteps.clean({
        nodes: [
            { id: 't', kind: 'trigger', x: 0, y: 0, title: '', description: '', rules: { event: 'manual' } },
            {
                id: 'fix',
                kind: 'agent',
                x: 0,
                y: 200,
                title: '',
                description: '',
                rules: {
                    machine_id: machine.id,
                    service: 'docker:agent1',
                    agent: 'claude',
                    prompt: 'Fix the failing build.',
                    repo: 'acme/shop',
                    branch: 'main',
                    pull_request: true,
                    minutes: 15,
                    ...agent,
                },
            },
        ],
        edges: [{ id: 'e1', source: 't', port: 'out', target: 'fix' }],
    });

    return (await workspace.workflows().create({
        name: 'Fix builds',
        graph,
        enabled: true,
        run_as: workspace.owner_id,
        trigger: 'manual',
    })) as Workflow;
}

async function sandboxJobDone(machine: Machine, job: DaemonJob, log: string[], exit = 0): Promise<void> {
    (
        await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson('/api/gateway/machines/' + machine.uid + '/ingest', {
            envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state: 'succeeded', log, result: { exit_code: exit } } }],
        })
    ).assertOk();
}

test('on an up-to-date daemon an agent step runs in a fresh container, cloned outside it, with an allow list', async () => {
    const [workspace, machine] = await sandboxWorkspace();
    const workflow = await sandboxFlow(workspace, machine, { allow_hosts: 'api.example.com, *.cdn.example.com' });

    const run = (await WorkflowEngine.make().start(workflow, 'manual', 'Run by hand', {}, await ownerOf(workspace)))!;
    const job = (await DaemonJob.query().sole()) as DaemonJob;
    const spec = specOf(job);

    expect(job.kind).toBe('agent_run');
    expect(run.steps.fix.isolation).toBe('container');
    expect(run.steps.fix.message).toContain('in a fresh container on web-1');
    expect(run.steps.fix.timeout).toBe(30);
    expect((job.command as Row).timeout_secs).toBe(15 * 60 + 660);
    expect(spec.type).toBe('agent_run');
    expect(spec.run).toBe(`wf${run.id}-fix`);
    expect(spec.service).toBe('docker:agent1');
    expect(spec.tools).toStrictEqual(['/opt/agent']);
    expect(spec.timeout_secs).toBe(15 * 60);
    expect(spec.command).toBe('exec sh -c "$SERVEROS_AGENT_SCRIPT" serveros-agent');
    // The daemon clones with the token; it never goes into the container, or into daemon_jobs.
    expect(spec.checkout).toStrictEqual({ repo: 'https://github.com/acme/shop.git', branch: 'main' });
    expect(JSON.stringify(job.command)).not.toContain('ghs_read_token');
    expect(sentJobOf(job)?.checkout).toStrictEqual({ repo: 'https://github.com/acme/shop.git', branch: 'main', token: 'ghs_read_token' });
    expect(spec.env).not.toHaveProperty('SERVEROS_GH_TOKEN');
    expect(sentJobOf(job)?.env).not.toHaveProperty('SERVEROS_GH_TOKEN');
    expect(JSON.stringify(sentJobOf(job)?.env)).not.toContain('ghs_read_token');
    expect(spec.env.SERVEROS_AGENT_HANDOFF).toBe('1');
    expect(spec.service_env).toEqual(expect.arrayContaining(['PATH', 'ANTHROPIC_API_KEY']));
    expect(spec.service_env).not.toContain('GH_TOKEN');
    expect(spec.allow_hosts).toEqual(
        expect.arrayContaining(['api.anthropic.com', 'github.com', 'registry.npmjs.org', 'pypi.org', 'crates.io', 'proxy.golang.org', 'repo.packagist.org', 'rubygems.org', 'api.example.com', '*.cdn.example.com']),
    );
    expect(spec.allow_hosts).not.toContain('api.openai.com');

    // Audited as a command run on the machine, with what it could reach.
    const activity = (await Activity.query().where('action', 'console.command').sole()) as Activity;
    expect((activity.meta as Row).isolated).toBe(true);
    expect((activity.meta as Row).allowed).toContain('api.example.com');

    Http.assertSent(
        (r: ClientRequest) => r.url().endsWith('/access_tokens') && JSON.stringify((r.data() as Row).permissions) === JSON.stringify({ contents: 'read', metadata: 'read' }),
    );
});

test('an older daemon keeps the shared container, and the step says so', async () => {
    const [workspace, machine] = await sandboxWorkspace('0.1.1-pre.59');
    const workflow = await sandboxFlow(workspace, machine);

    const run = (await WorkflowEngine.make().start(workflow, 'manual', 'Run by hand', {}, await ownerOf(workspace)))!;
    const job = (await DaemonJob.query().sole()) as DaemonJob;

    expect(DaemonJobQueue.canRunIsolatedAgents(machine)).toBe(false);
    expect(job.kind).toBe('service_exec');
    expect(specOf(job)).not.toHaveProperty('allow_hosts');
    // As sent: daemon_jobs never keeps the token (AgentSpec.SECRET_ENV).
    expect(sentJobOf(job)?.env.SERVEROS_GH_TOKEN).toBe('ghs_read_token');
    expect(run.steps.fix.isolation).toBe('shared');
    expect(run.steps.fix.timeout).toBe(20);

    // The editor knows which machines run agents the old way, to say so.
    (await actingAs(await ownerOf(workspace)).get(workspace.url(`/workflows/${workflow.id}`))).assertInertia((page: AssertableInertia) =>
        page.where('options.machines.0.isolates', false).etc(),
    );
});

test('the hosts the proxy blocked land on the step, from the daemon’s line only', async () => {
    const [workspace, machine] = await sandboxWorkspace();
    const workflow = await sandboxFlow(workspace, machine, { pull_request: false });
    const run = (await WorkflowEngine.make().start(workflow, 'manual', 'Run by hand', {}, await ownerOf(workspace)))!;
    const job = (await DaemonJob.query().sole()) as DaemonJob;

    await sandboxJobDone(machine, job, [
        '::serveros-model:: claude-haiku-5-5',
        '::serveros-summary::',
        'Looked into it.',
        '::serveros-blocked:: evil.example.com files.example.org host.docker.internal:11434 <script>',
    ]);

    const step = (await run.fresh())!.steps.fix as Row;
    expect(step.state).toBe('succeeded');
    expect(step.isolation).toBe('container');
    expect(step.blocked).toStrictEqual(['evil.example.com', 'files.example.org', 'host.docker.internal:11434']);
    expect(step.summary).toBe('Looked into it.');

    // A shared container's output can't claim to have been blocked.
    const done = (await job.fresh())!;
    await done.forceFill({ kind: 'service_exec' }).save();
    expect(AgentSpec.outcome(done).blocked).toStrictEqual([]);
});

test('Also allow takes host names only, and each agent reaches its own model’s API', () => {
    expect(AgentSpec.problem({ prompt: 'x', allow_hosts: 'api.example.com, *.example.org registry.local:5000' })).toBeNull();
    expect(AgentSpec.problem({ prompt: 'x', allow_hosts: 'https://api.example.com' })).toContain('Also allow takes host names');
    expect(AgentSpec.problem({ prompt: 'x', allow_hosts: 'a b/c' })).toContain('Also allow takes host names');
    expect(AgentSpec.problem({ prompt: 'x', allow_hosts: '*' })).toContain('Also allow takes host names');
    expect(
        AgentSpec.problem({
            prompt: 'x',
            allow_hosts: Array.from({ length: AgentSpec.MAX_ALLOW + 1 }, (_, i) => `h${i + 1}.example.com`).join(','),
        }),
    ).toContain('Also allow takes host names');

    expect(AgentSpec.allowHosts('codex', '', null, {})).toContain('api.openai.com');
    expect(AgentSpec.allowHosts('codex', '', null, {})).not.toContain('api.anthropic.com');
    expect(AgentSpec.allowHosts('opencode', 'openrouter/qwen', null, {})).toEqual(expect.arrayContaining(['openrouter.ai', 'models.dev']));
    expect(AgentSpec.allowHosts('opencode', 'ollama/qwen3-coder:30b', null, {})).toContain('host.docker.internal:11434');
    expect(AgentSpec.allowHosts('opencode', 'ollama/qwen3-coder:30b', 'https://ollama.example.com', {})).toContain('ollama.example.com:443');
    expect(AgentSpec.allowHosts('claude', '', null, { allow_hosts: 'API.Example.com' })).toContain('api.example.com');
    expect(AgentSpec.allowHosts('claude', '', null, {})).not.toContain('registry-1.docker.io');
    expect(AgentSpec.allowHosts('claude', '', null, {})).not.toContain('ghcr.io');
});

test('the script works in the daemon’s checkout when it has one, and clones only when it doesn’t', () => {
    const script = AgentSpec.script();

    expect(script).toContain('work="$SERVEROS_AGENT_WORK"');
    expect(script).toContain('cd "$SERVEROS_AGENT_CHECKOUT"');
    expect(script).toContain('elif [ -n "${SERVEROS_AGENT_REPO:-}" ]; then');
});

test('an agent task takes Also allow, shows how each run was isolated, and stopping one cancels its job', async () => {
    const [workspace, machine] = await sandboxWorkspace();
    const owner = await ownerOf(workspace);

    (
        await actingAs(owner).post(workspace.url() + '/agents', {
            prompt: 'Fix the coupon total at checkout.',
            machine_id: machine.id,
            service: 'docker:agent1',
            agent: 'claude',
            repo: 'acme/shop',
            branch: 'main',
            pull_request: true,
            agents: 1,
            allow_hosts: 'api.stripe.com',
        })
    ).assertRedirect();

    const task = (await AgentTask.query().sole()) as AgentTask;
    const job = (await DaemonJob.query().sole()) as DaemonJob;
    expect(job.kind).toBe('agent_run');
    expect(specOf(job).allow_hosts).toContain('api.stripe.com');

    (await actingAs(owner).get(workspace.url(`/agents/${task.id}`))).assertInertia((page: AssertableInertia) =>
        page.where('task.isolates', true).where('task.agents.0.isolation', 'container').where('task.agents.0.blocked', []).etc(),
    );

    (await actingAs(owner).post(workspace.url(`/agents/${task.id}/stop`))).assertRedirect();

    // The daemon stops the run and removes its container; nothing is sent to the shared one.
    expect((await job.fresh())!.state).toBe('cancelled');
    expect(await DaemonJob.query().where('kind', 'service_exec').count()).toBe(0);
    Http.assertSent((r: ClientRequest) => r.url().endsWith('/control') && ((r.data() as Row).control?.type ?? null) === 'cancel_job' && (r.data() as Row).control.job_id === job.id);

    // Also allow that isn't host names is turned down.
    (
        await actingAs(owner).post(workspace.url() + '/agents', {
            prompt: 'Again.',
            machine_id: machine.id,
            service: 'docker:agent1',
            agent: 'claude',
            repo: 'acme/shop',
            pull_request: false,
            agents: 1,
            allow_hosts: 'http://x.example.com/path',
        })
    ).assertSessionHasErrors('prompt');
});

test('an agent run’s output is a console’s: hidden from people who don’t see the console', async () => {
    const [, machine] = await sandboxWorkspace();
    const job = new DaemonJob().forceFill({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'agent_run',
        state: 'succeeded',
        command: { job: { type: 'agent_run' } },
        log: ['the agent read .env'],
        result: { exit_code: 0 },
    });
    await job.save();

    expect((await job.toPageProps(false, true)).log).toStrictEqual([]);
    expect((await job.toPageProps(true, true)).log).toStrictEqual(['the agent read .env']);
});
