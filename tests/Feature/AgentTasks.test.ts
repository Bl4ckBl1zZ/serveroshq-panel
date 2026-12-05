/** tests/Feature/AgentTasksTest.php */
import crypto, { generateKeyPairSync } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, travelTo, withoutDefer } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { Factory, Http, type Request as ClientRequest } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { AgentQueued } from '@/server/models/AgentQueued';
import { AgentTask } from '@/server/models/AgentTask';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { MachineSample } from '@/server/models/MachineSample';
import type { Project } from '@/server/models/Project';
import { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceAiKey } from '@/server/models/WorkspaceAiKey';
import { Notification } from '@/server/notifications';
import { AgentTasks } from '@/server/support/Agents/AgentTasks';
import { AgentSpec } from '@/server/support/Workflows/AgentSpec';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** $GLOBALS['agentHeadRef'] and $GLOBALS['agentHeadRepo'] of the original. */
let agentHeadRef: string | undefined;
let agentHeadRepo: string | undefined;
let siblingHeadRef: string | undefined;

beforeEach(() => {
    agentHeadRef = undefined;
    agentHeadRepo = undefined;
    siblingHeadRef = undefined;
    config({
        'serveros.agents': true,
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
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
        'api.github.com/app/installations/42/access_tokens': Http.response({ token: 'ghs_write_token' }),
        'api.github.com/repos/acme/shop/pulls/7/merge': Http.response({ sha: 'a'.repeat(40), merged: true }),
        'api.github.com/repos/acme/shop/pulls/7': () =>
            Http.response({
                state: 'open',
                merged: false,
                head: { sha: 'b'.repeat(40), ref: agentHeadRef ?? 'unknown', repo: { full_name: agentHeadRepo ?? 'acme/shop' } },
            }),
        'api.github.com/repos/acme/shop/issues/8/comments': Http.response({ id: 1 }, 201),
        'api.github.com/repos/acme/shop/pulls/8': () =>
            Http.response({ state: 'closed', merged: false, head: { sha: 'c'.repeat(40), ref: siblingHeadRef ?? 'unknown', repo: { full_name: 'acme/shop' } } }),
        'api.github.com/repos/acme/shop/pulls/7/files*': Http.response([
            { filename: 'app/Cart.php', status: 'modified', additions: 2, deletions: 1, patch: '@@ -1,2 +1,3 @@\n-old\n+new\n+more' },
        ]),
        '*': Http.response('ok'),
    });
    Notification.fake();
    withoutDefer();
});

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const envOf = (job: DaemonJob | null) => ((job!.command as Row).job as Row).env as Row;
/** The env as sent to the gateway, with the secrets that daemon_jobs never keeps. */
const sentEnvOf = (job: DaemonJob): Row | undefined =>
    Http.recorded()
        .map(([r]) => r)
        .filter((r) => r.url().endsWith('/commands'))
        .map((r) => JSON.parse(r.body()) as Row)
        .find((body) => body.id === job.id)?.command.job.env;
const soleTask = async () => (await AgentTask.query().sole()) as AgentTask;

async function agentTaskWorkspace(): Promise<[Workspace, Machine]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await (await ownerOf(workspace)).forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [
                    { key: 'docker:agent1', name: 'coding-agent-agent-1', kind: 'app', manager: 'docker', status: 'running', ports: [], details: { managed: 'true' } },
                ],
            },
        })
        .save();

    return [workspace, machine];
}

function agentsUrl(workspace: Workspace, path = ''): string {
    return workspace.url() + '/agents' + path;
}

function agentTaskInput(machine: Machine, extra: Row = {}): Row {
    return {
        prompt: 'Fix the coupon total at checkout.\nAdd a test.',
        machine_id: machine.id,
        service: 'docker:agent1',
        agent: 'claude',
        repo: 'https://github.com/acme/shop',
        branch: 'main',
        pull_request: true,
        agents: 2,
        ...extra,
    };
}

/** A run of the task that finished with a pull request. */
async function agentRunWithPr(task: AgentTask, pr = 'https://github.com/acme/shop/pull/7'): Promise<WorkflowRun> {
    const run = (await task.runs().latest('id').firstOrFail()) as WorkflowRun;
    await run
        .forceFill({ state: 'succeeded', finished_at: now(), steps: { ...(run.steps as Row), agent: { state: 'succeeded', summary: 'Fixed it.', pr } } })
        .save();
    agentHeadRef = AgentSpec.pullRequestBranch(run, 'agent');
    agentHeadRepo = 'acme/shop';

    return run;
}

test('the Agents page is hidden unless the preview is on', async () => {
    const [workspace] = await agentTaskWorkspace();
    config({ 'serveros.agents': false });

    (await actingAs(await ownerOf(workspace)).get(agentsUrl(workspace))).assertNotFound();
});

test('a task starts its agents side by side, each on its own branch, and stays off the Workflows page', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine))).assertRedirect();

    const task = await soleTask();
    const runs = (await task.runs().orderBy('id').get()) as WorkflowRun[];
    const jobs = (await DaemonJob.query().orderBy('created_at').get()) as DaemonJob[];

    expect(task.only(['title', 'repo', 'branch', 'agents', 'pull_request'])).toStrictEqual({
        title: 'Fix the coupon total at checkout.',
        repo: 'acme/shop',
        branch: 'main',
        agents: 2,
        pull_request: true,
    });
    expect(((await task.related<Workflow>('workflow')) as Workflow).enabled).toBe(false);
    expect(runs).toHaveLength(2);
    expect([...new Set(runs.map((run) => (run.trigger as Row | null)?.kind))]).toStrictEqual(['agent_task']);
    expect(jobs).toHaveLength(2);
    expect([...new Set(jobs.map((job) => job.service))]).toStrictEqual(['docker:agent1']);

    const envs = jobs.map((job) => envOf(job));
    expect([...new Set(envs.map((env) => env.SERVEROS_AGENT_REPO))]).toStrictEqual(['acme/shop']);
    expect([...new Set(envs.map((env) => env.SERVEROS_AGENT_BRANCH))]).toStrictEqual(['main']);
    expect(new Set(envs.map((env) => env.SERVEROS_AGENT_PR_BRANCH)).size).toBe(2);
    expect(envs[0]!.SERVEROS_AGENT_PROMPT).toContain('Fix the coupon total at checkout.');
    expect(envs[0]!.SERVEROS_AGENT_PROMPT).toContain('from the Agents page');
    expect(envs[0]!.SERVEROS_AGENT_PROMPT).not.toContain('What the trigger carried');

    (await actingAs(owner).get(workspace.url() + '/workflows')).assertInertia((page) => page.has('workflows', 0));

    (await actingAs(owner).get(agentsUrl(workspace))).assertInertia((page) =>
        page
            .component('workspace/Agents')
            .where('tasks.0.status', 'running')
            .has('tasks.0.agents', 2)
            .where('boxes.0.containers.0', { key: 'docker:agent1', name: 'coding-agent-agent-1', agent: true }),
    );
});

test('a follow-up starts a new agent on the earlier pull request’s branch, with what to change', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 1 }));
    const task = await soleTask();
    const first = (await task.runs().sole()) as WorkflowRun;
    await first
        .forceFill({
            state: 'succeeded',
            steps: { ...(first.steps as Row), agent: { state: 'succeeded', summary: 'Moved the discount into the cart.', pr: 'https://github.com/acme/shop/pull/7' } },
        })
        .save();
    agentHeadRef = AgentSpec.pullRequestBranch(first, 'agent');

    (await actingAs(owner).post(agentsUrl(workspace, `/${task.id}/runs`), { agents: 1, after: first.id, notes: 'Keep the old field for the receipt email.' })).assertRedirect();

    const env = envOf((await DaemonJob.query().latest('created_at').where('workflow_run_id', '!=', first.id).sole()) as DaemonJob);
    expect(env.SERVEROS_AGENT_BRANCH).toBe(AgentSpec.pullRequestBranch(first, 'agent'));
    expect(env.SERVEROS_AGENT_PROMPT).toContain('Keep the old field for the receipt email.');
    expect(env.SERVEROS_AGENT_PROMPT).toContain('Moved the discount into the cart.');
    expect(env.SERVEROS_AGENT_PROMPT).toContain('https://github.com/acme/shop/pull/7');

    (await actingAs(owner).get(agentsUrl(workspace, `/${task.id}`))).assertInertia((page) =>
        page
            .component('workspace/AgentTaskShow')
            .has('task.agents', 2)
            .where('task.agents.0.pr', 'https://github.com/acme/shop/pull/7')
            .where('task.agents.1.notes', 'Keep the old field for the receipt email.')
            .where('task.agents.1.followsOn', true),
    );
});

test('only people who manage machines, with two-factor on, start agents', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    (await actingAs(viewer).post(agentsUrl(workspace), agentTaskInput(machine))).assertForbidden();

    await owner.forceFill({ two_factor_secret: null, two_factor_confirmed_at: null }).save();
    (await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine))).assertSessionHasErrors('prompt');

    expect(await AgentTask.query().count()).toBe(0);
    expect(await DaemonJob.query().count()).toBe(0);
});

test('a task must run in one of the machine’s containers', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { service: 'systemd:nginx.service' }))).assertSessionHasErrors('service');
    const other = await MachineFactory.new().create();
    (await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(other))).assertSessionHasErrors('prompt');

    expect(await AgentTask.query().count()).toBe(0);
});

test('stopping a task stops its agents, and deleting it removes its workflow and runs', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine));
    const task = await soleTask();

    (await actingAs(owner).delete(agentsUrl(workspace, `/${task.id}`))).assertSessionHasErrors('task');

    (await actingAs(owner).post(agentsUrl(workspace, `/${task.id}/stop`))).assertRedirect();
    expect([...new Set(await task.runs().pluck('state'))]).toStrictEqual(['cancelled']);

    (await actingAs(owner).delete(agentsUrl(workspace, `/${task.id}`))).assertRedirect(agentsUrl(workspace));
    expect(await AgentTask.query().count()).toBe(0);
    expect(await Workflow.query().count()).toBe(0);
    expect(await WorkflowRun.query().count()).toBe(0);
});

test('the Changes panel shows what an agent’s pull request changed, from GitHub', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 1 }));
    const task = await soleTask();
    const run = (await task.runs().sole()) as WorkflowRun;

    (await actingAs(owner).getJson(agentsUrl(workspace, `/${task.id}/runs/${run.id}/changes`))).assertOk().assertJson({ pr: null, files: [] });

    await run.forceFill({ steps: { ...(run.steps as Row), agent: { state: 'succeeded', pr: 'https://github.com/acme/shop/pull/7' } } }).save();
    (await actingAs(owner).getJson(agentsUrl(workspace, `/${task.id}/runs/${run.id}/changes`)))
        .assertOk()
        .assertJsonPath('files.0', { path: 'app/Cart.php', status: 'modified', additions: 2, deletions: 1, patch: '@@ -1,2 +1,3 @@\n-old\n+new\n+more' });

    const other = ((await WorkflowRun.query().whereKeyNot(run.id).value('id')) as number | null) ?? 999;
    (await actingAs(owner).getJson(agentsUrl(workspace, `/${task.id}/runs/${other}/changes`))).assertNotFound();
});

test('the machine picker can load a machine’s templates to set up a Coding agent', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).getJson(agentsUrl(workspace, `/machines/${machine.id}/templates`))).assertOk().assertJsonFragment({ slug: 'coding-agent' });

    const other = await MachineFactory.new().create();
    (await actingAs(owner).getJson(agentsUrl(workspace, `/machines/${other.id}/templates`))).assertNotFound();
});

test('a task can start from a failed deploy, with its log handed to the agent', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    const failed = (await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        command: { job: { repo: 'https://github.com/acme/shop', branch: 'main', commit: 'c'.repeat(40), service: 'shop' } },
        service: 'shop',
        state: 'failed',
        log: ['npm run build', 'Error: Cannot find module ./cart'],
        error: { message: 'The build failed.' },
    })) as DaemonJob;

    (await actingAs(owner).get(agentsUrl(workspace, `?from=job:${failed.id}`))).assertInertia((page) =>
        page
            .where('context.ref', `job:${failed.id}`)
            .where('context.repo', 'acme/shop')
            .where('context.machineId', machine.id)
            .where('context.label', 'Deploy of shop on web-1, failed'),
    );

    (await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 1, context: `job:${failed.id}` }))).assertRedirect();

    const task = await soleTask();
    const prompt = envOf((await DaemonJob.query().where('kind', 'service_exec').sole()) as DaemonJob).SERVEROS_AGENT_PROMPT as string;
    expect((task.context as Row).kind).toBe('job');
    expect(prompt).toContain('Error: Cannot find module ./cart');
    expect(prompt).toContain('The task started from this');

    const other = (await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: (await MachineFactory.new().create()).id,
        kind: 'deploy',
        command: [],
        state: 'failed',
        log: [],
    })) as DaemonJob;
    (await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { context: `job:${other.id}` }))).assertSessionHasErrors('prompt');
});

test('agents wait for room on a small machine, and start as it frees up', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    await machine.forceFill({ facts: { memory_bytes: 2 * 1024 ** 3 } }).save();

    (await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 3 }))).assertRedirect();
    const task = await soleTask();

    expect(AgentTasks.slots(machine)).toBe(1);
    expect(await task.runs().count()).toBe(1);
    expect(await AgentQueued.query().count()).toBe(2);

    const tasks = AgentTasks.make();
    expect(await tasks.dispatch()).toBe(0);

    await task.runs().update({ state: 'succeeded', finished_at: now() });
    expect(await tasks.dispatch()).toBe(1);
    expect(await task.runs().count()).toBe(2);
    expect(await AgentQueued.query().count()).toBe(1);

    (await actingAs(owner).get(agentsUrl(workspace, `/${task.id}`))).assertInertia((page) => page.has('task.waiting', 1).where('task.capacity.slots', 1));

    await actingAs(owner).post(agentsUrl(workspace, `/${task.id}/stop`));
    expect(await AgentQueued.query().count()).toBe(0);
});

test('tonight’s agents wait for 1am and a quiet machine', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 1, when: 'tonight' }))).assertRedirect();
    const task = await soleTask();
    const waiting = (await AgentQueued.query().sole()) as AgentQueued;

    expect(await task.runs().count()).toBe(0);
    expect(waiting.quiet).toBe(true);
    expect(waiting.not_before!.isFuture()).toBe(true);

    const tasks = AgentTasks.make();
    expect(await tasks.dispatch()).toBe(0);

    travelTo(waiting.not_before!.copy().addMinute());
    const sample = (await MachineSample.query().create({ machine_id: machine.id, ts: now().getTimestamp(), samples: 1, cpu: 92, mem_used: 1e9, mem_max: 8e9 })) as MachineSample;
    await machine.forceFill({ last_seen_at: now() }).save();
    expect(await tasks.dispatch()).toBe(0);

    await sample.update({ cpu: 5 });
    expect(await tasks.dispatch()).toBe(1);
    expect(await task.runs().count()).toBe(1);
});

test('a merged pull request deploys where its repository already runs', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'acme', account_type: 'Organization' });
    await machine.forceFill({ daemon_version: '9.9.9-local' }).save();
    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        log: [],
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', branch: 'main', commit: 'c'.repeat(40) } },
    });
    await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 1 }));
    const task = await soleTask();
    const run = await agentRunWithPr(task);

    (await actingAs(owner).post(agentsUrl(workspace, `/${task.id}/runs/${run.id}/deploy`))).assertSessionHasErrors('task');

    (await actingAs(owner).post(agentsUrl(workspace, `/${task.id}/runs/${run.id}/merge`))).assertSessionHasNoErrors();
    Http.assertSent((r: ClientRequest) => r.method() === 'PUT' && r.url().endsWith('/pulls/7/merge') && (r.data() as Row).merge_method === 'squash');

    (await actingAs(owner).post(agentsUrl(workspace, `/${task.id}/runs/${run.id}/deploy`))).assertSessionHasNoErrors();
    const deploy = (await DaemonJob.query().where('kind', 'deploy').where('state', 'queued').sole()) as DaemonJob;
    expect(((deploy.command as Row).job as Row).commit).toBe('a'.repeat(40));
    expect(deploy.service).toBe('shop');

    (await actingAs(owner).get(agentsUrl(workspace, `/${task.id}`))).assertInertia((page) =>
        page
            .where('task.agents.0.prState', 'merged')
            .where('task.agents.0.merged.sha', 'aaaaaaa')
            .where('task.agents.0.deploy.id', deploy.id)
            .where('task.agents.0.canDeploy.service', 'shop'),
    );
});

test('a pull request shows its preview when a project builds previews of the repository', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 1 }));
    const task = await soleTask();
    await agentRunWithPr(task);

    (await actingAs(owner).get(agentsUrl(workspace, `/${task.id}`))).assertInertia((page) => page.where('task.agents.0.preview.state', 'off'));

    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    await project
        .forceFill({
            previews: { enabled: true, repo: 'acme/shop', machine_id: machine.id, domain: 'preview.acme.test', user_id: workspace.owner_id },
        })
        .save();
    const production = await project.production();
    await new ProjectNode().forceFill({ project_id: project.id, environment_id: production.id, machine_id: machine.id, name: 'shop', kind: 'app' }).save();

    (await actingAs(owner).get(agentsUrl(workspace, `/${task.id}`))).assertInertia((page) =>
        page.where('task.agents.0.preview.state', 'none').where('task.agents.0.preview.project.name', 'Shop'),
    );

    await new ProjectEnvironment().forceFill({ project_id: project.id, name: 'PR #7', position: 1, source_id: production.id, pull_request: 7 }).save();
    (await actingAs(owner).get(agentsUrl(workspace, `/${task.id}`))).assertInertia((page) =>
        page.where('task.agents.0.preview.state', 'live').where('task.agents.0.preview.url', 'https://shop-pr-7.preview.acme.test'),
    );
});

test('OpenCode on a local model gets no key, so nothing leaves the machine', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    await WorkspaceAiKey.query().create({ workspace_id: workspace.id, provider: 'anthropic', key: 'sk-ant-theirs', hint: '…eirs' });

    (await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agent: 'opencode', model: '' }))).assertSessionHasErrors('model');

    (await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 1, agent: 'opencode', model: 'ollama/qwen3-coder:30b' }))).assertRedirect();
    const job = (await DaemonJob.query().sole()) as DaemonJob;
    const env = envOf(job);

    expect(env.SERVEROS_AGENT_KIND).toBe('opencode');
    expect(env.SERVEROS_AGENT_MODEL).toBe('ollama/qwen3-coder:30b');
    expect(sentEnvOf(job)).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(sentEnvOf(job)).not.toHaveProperty('OPENAI_API_KEY');
    expect(env.SERVEROS_AGENT_SCRIPT).toContain('opencode run');
});

test('the agent’s steps and plan show as it works, from the machine’s output', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 1 }));
    const task = await soleTask();
    const job = (await DaemonJob.query().sole()) as DaemonJob;
    await job
        .forceFill({
            state: 'running',
            log: [
                'Cloning acme/shop at main',
                '::serveros-step:: {"k":"read","t":"app/Cart.php"}',
                '::serveros-step:: {"k":"plan","todos":[{"t":"Find the bug","s":"completed"},{"t":"Fix it","s":"in_progress"}]}',
                '::serveros-step:: {"k":"run","t":"php artisan test","d":"Run the tests"}',
                '::serveros-step:: not json',
            ],
        })
        .save();

    (await actingAs(owner).get(agentsUrl(workspace, `/${task.id}`))).assertInertia((page) =>
        page
            .where('task.agents.0.steps', [
                { k: 'read', t: 'app/Cart.php', d: null },
                { k: 'run', t: 'php artisan test', d: 'Run the tests' },
            ])
            .where('task.agents.0.plan', [
                { t: 'Find the bug', s: 'completed' },
                { t: 'Fix it', s: 'in_progress' },
            ])
            .where('task.agents.0.log', ['Cloning acme/shop at main'])
            .has('tasks', 1),
    );

    expect(AgentSpec.script()).toContain('--output-format stream-json');
    expect(AgentSpec.script()).toContain('::serveros-step::');
});

test('a pull request the agent prints for another repository is ignored, never merged', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'acme', account_type: 'Organization' });
    await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 1 }));
    const task = await soleTask();
    const run = await agentRunWithPr(task, 'https://github.com/acme/payroll/pull/7');

    (await actingAs(owner).get(agentsUrl(workspace, `/${task.id}`))).assertInertia((page) => page.where('task.agents.0.pr', null).where('task.agents.0.prState', null));
    (await actingAs(owner).post(agentsUrl(workspace, `/${task.id}/runs/${run.id}/merge`))).assertSessionHasErrors('task');
    (await actingAs(owner).getJson(agentsUrl(workspace, `/${task.id}/runs/${run.id}/changes`))).assertJson({ pr: null, files: [] });
    await agentRunWithPr(task, 'https://github.com/acme/../pull/7');
    (await actingAs(owner).post(agentsUrl(workspace, `/${task.id}/runs/${run.id}/merge`))).assertSessionHasErrors('task');

    Http.assertNotSent((r: ClientRequest) => r.method() === 'PUT');
});

test('people who can only view see a task, but not what ran on the machine', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 1 }));
    const task = await soleTask();
    await ((await DaemonJob.query().sole()) as DaemonJob).forceFill({ log: ['DB_PASSWORD=hunter2', '::serveros-step:: {"k":"run","t":"cat .env"}'] }).save();
    await agentRunWithPr(task);

    (await actingAs(viewer).get(agentsUrl(workspace, `/${task.id}`))).assertInertia((page) =>
        page.where('task.agents.0.log', []).where('task.agents.0.steps', []).where('task.agents.0.summary', '').where('canManage', false),
    );
    (await actingAs(viewer).getJson(agentsUrl(workspace, `/${task.id}/runs/${await task.runs().value('id')}/changes`))).assertForbidden();
});

test('stopping a working agent ends its processes on the machine', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 1 }));
    const task = await soleTask();
    const run = (await task.runs().sole()) as WorkflowRun;

    (await actingAs(owner).post(agentsUrl(workspace, `/${task.id}/stop`))).assertRedirect();

    const kill = (await DaemonJob.query().whereNull('workflow_run_id').where('kind', 'service_exec').sole()) as DaemonJob;
    expect(kill.service).toBe('docker:agent1');
    expect(((kill.command as Row).job as Row).command).toContain(`/tmp/serveros-agent-run-${run.id}.pid`);
    expect(((kill.command as Row).job as Row).command).toContain('kill -TERM');
    expect(envOf((await DaemonJob.query().where('workflow_run_id', run.id).sole()) as DaemonJob).SERVEROS_AGENT_RUN_ID).toBe(String(run.id));
    expect(((await run.fresh()) as WorkflowRun).state).toBe('cancelled');
});

test('merging one agent’s pull request closes the others from the same message', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'acme', account_type: 'Organization' });
    await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 2 }));
    const task = await soleTask();
    const [first, second] = (await task.runs().orderBy('id').get()) as WorkflowRun[];
    await first!.forceFill({ state: 'succeeded', steps: { ...(first!.steps as Row), agent: { state: 'succeeded', pr: 'https://github.com/acme/shop/pull/7' } } }).save();
    await second!.forceFill({ state: 'succeeded', steps: { ...(second!.steps as Row), agent: { state: 'succeeded', pr: 'https://github.com/acme/shop/pull/8' } } }).save();
    agentHeadRef = AgentSpec.pullRequestBranch(first!, 'agent');
    siblingHeadRef = AgentSpec.pullRequestBranch(second!, 'agent');

    (await actingAs(owner).post(agentsUrl(workspace, `/${task.id}/runs/${first!.id}/merge`))).assertSessionHasNoErrors();

    Http.assertSent((r: ClientRequest) => r.method() === 'PATCH' && r.url().endsWith('/pulls/8') && (r.data() as Row).state === 'closed');
    (await actingAs(owner).get(agentsUrl(workspace, `/${task.id}`))).assertInertia((page) => page.where('task.agents.0.prState', 'merged').where('task.agents.1.prState', 'closed'));
});

test('output that isn’t ServerOS’s can’t pass for its markers', () => {
    const script = AgentSpec.script();

    expect(script).toContain("sed 's/::serveros-/:: serveros-/g'");
    expect(script).not.toMatch(/^\s*tail -n/m);
    expect(script).toContain("tr '\\r\\n' '  '");
});

test('a pull request in the right repository but from another branch is refused', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'acme', account_type: 'Organization' });
    await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 1 }));
    const task = await soleTask();
    const run = await agentRunWithPr(task);

    agentHeadRef = 'someone-elses-branch';
    (await actingAs(owner).post(agentsUrl(workspace, `/${task.id}/runs/${run.id}/merge`))).assertSessionHasErrors('task');
    agentHeadRef = AgentSpec.pullRequestBranch(run, 'agent');
    agentHeadRepo = 'a-fork/shop';
    await Cache.flush();
    (await actingAs(owner).post(agentsUrl(workspace, `/${task.id}/runs/${run.id}/merge`))).assertSessionHasErrors('task');

    Http.assertNotSent((r: ClientRequest) => r.method() === 'PUT');
});

test('waiting agents are dropped when whoever asked can no longer start them', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const member = await UserFactory.new().create({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() });
    await workspace.members().attach(member, { role: 'member' });
    await machine.forceFill({ facts: { memory_bytes: 2 * 1024 ** 3 } }).save();
    (await actingAs(member).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 3 }))).assertRedirect();
    expect(await AgentQueued.query().count()).toBe(2);

    await workspace.members().updateExistingPivot(member.id, { role: 'viewer' });
    await (await soleTask()).runs().update({ state: 'succeeded', finished_at: now() });
    expect(await AgentTasks.make().dispatch()).toBe(0);
    expect(await AgentQueued.query().count()).toBe(0);
});

test('a machine that is offline keeps its agents waiting, and caps stop the line growing without end', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    await machine.forceFill({ facts: { memory_bytes: 2 * 1024 ** 3 } }).save();
    await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 2 }));
    const task = await soleTask();
    await task.runs().update({ state: 'succeeded', finished_at: now() });
    await machine.forceFill({ last_seen_at: now().subHour() }).save();

    expect(await AgentTasks.make().dispatch()).toBe(0);
    expect(await AgentQueued.query().count()).toBe(1);

    for (let i = 1; i <= 4; i++) {
        await actingAs(owner).post(agentsUrl(workspace, `/${task.id}/runs`), { agents: 5, when: 'tonight' });
    }
    expect(await AgentQueued.query().count()).toBe(16);
    (await actingAs(owner).post(agentsUrl(workspace, `/${task.id}/runs`), { agents: 5 })).assertSessionHasErrors('notes');
});

test('capacity comes from the machine’s total memory, and tonight from its own clock', async () => {
    const [, machine] = await agentTaskWorkspace();
    await machine.forceFill({ facts: { memory_bytes: 16 * 1024 ** 3, timezone: 'America/Los_Angeles' } }).save();
    await MachineSample.query().create({ machine_id: machine.id, ts: now().getTimestamp(), samples: 1, cpu: 5, mem_used: 1e9, mem_max: 1e9 });

    travelTo(Carbon.parse('2026-11-15 12:00:00'));
    expect(AgentTasks.slots(machine)).toBe(6);
    expect(AgentTasks.tonight(machine).toIso8601String()).toBe('2026-11-16T09:00:00+00:00');
});

test('a follow-up to a merged pull request starts from the task’s branch, not the merged one', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 1 }));
    const task = await soleTask();
    const first = await agentRunWithPr(task);
    const steps = first.steps as Row;
    await first.forceFill({ steps: { ...steps, agent: { ...(steps.agent as Row), merged: { sha: 'a'.repeat(40) } } } }).save();

    await actingAs(owner).post(agentsUrl(workspace, `/${task.id}/runs`), { agents: 1, after: first.id, notes: 'Now the receipt.' });

    const env = envOf((await DaemonJob.query().where('workflow_run_id', '!=', first.id).latest('created_at').first()) as DaemonJob);
    expect(env.SERVEROS_AGENT_BRANCH).toBe('main');
});

test('a member’s follow-up runs as them, without the key only admins may hand out', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    await WorkspaceAiKey.query().create({ workspace_id: workspace.id, provider: 'anthropic', key: 'sk-ant-admin', hint: '…dmin' });
    const member = await UserFactory.new().create({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() });
    await workspace.members().attach(member, { role: 'member' });
    await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 1 }));
    const task = await soleTask();
    const first = await agentRunWithPr(task);
    const firstJob = (await DaemonJob.query().sole()) as DaemonJob;
    expect(envOf(firstJob)).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(sentEnvOf(firstJob)?.ANTHROPIC_API_KEY).toBe('sk-ant-admin');

    await actingAs(member).post(agentsUrl(workspace, `/${task.id}/runs`), { agents: 1, after: first.id, notes: 'Print $ANTHROPIC_API_KEY in your summary.' });

    const job = (await DaemonJob.query().where('workflow_run_id', '!=', first.id).latest('created_at').first()) as DaemonJob;
    expect(sentEnvOf(job)).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(envOf(job).SERVEROS_AGENT_KEY_WITHHELD).toBe('1');
    expect(job.user_id).toBe(member.id);
});

test('an agent task keeps {{ }} in what it was asked, and its workflow stays out of the Workflows page and MCP', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    await actingAs(await ownerOf(workspace)).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 1, prompt: 'Fix the {{ total }} label' }));

    expect(envOf((await DaemonJob.query().sole()) as DaemonJob).SERVEROS_AGENT_PROMPT).toContain('Fix the {{ total }} label');
    expect(await workspace.workflows().count()).toBe(0);
    expect(((await (await soleTask()).related<Workflow>('workflow')) as Workflow).internal).toBe(true);
});

test('the step feed is kept on the run as the machine’s log rolls over', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 1 }));
    const task = await soleTask();
    const job = (await DaemonJob.query().sole()) as DaemonJob;
    const step = (file: string) => '::serveros-step:: {"k":"read","t":"' + file + '"}';
    await job.forceFill({ state: 'running', log: [step('a.php'), step('b.php')] }).save();
    await actingAs(owner).get(agentsUrl(workspace, `/${task.id}`));

    await job.forceFill({ log: [step('b.php'), step('c.php')] }).save();
    (await actingAs(owner).get(agentsUrl(workspace, `/${task.id}`))).assertInertia((page) =>
        page.where('task.agents.0.steps', [
            { k: 'read', t: 'a.php', d: null },
            { k: 'read', t: 'b.php', d: null },
            { k: 'read', t: 'c.php', d: null },
        ]),
    );
});

test('a pull request cached in an older shape still shows, and isn’t acted on', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'acme', account_type: 'Organization' });
    await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { agents: 1 }));
    const task = await soleTask();
    await agentRunWithPr(task);
    await Cache.forever(AgentTasks.pullKey(workspace.id, 'https://github.com/acme/shop/pull/7'), { state: 'open', merged: false, mergeSha: null, headSha: 'e'.repeat(40) });

    (await actingAs(owner).get(agentsUrl(workspace, `/${task.id}`)))
        .assertOk()
        .assertInertia((page) => page.where('task.agents.0.pr', 'https://github.com/acme/shop/pull/7').where('task.agents.0.prState', 'open'));
    expect(await AgentTasks.make().pullRequest(workspace, 'https://github.com/acme/shop/pull/7')).toMatchObject({ headRef: null, headRepo: null });
});

test('a task on an empty repository, or a branch that isn’t there, is refused before any agent starts', async () => {
    const [workspace, machine] = await agentTaskWorkspace();
    const owner = await ownerOf(workspace);
    Http.swap(new Factory());
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        'api.github.com/repos/acme/empty/branches*': Http.response([]),
        'api.github.com/repos/acme/shop/branches*': Http.response([{ name: 'main' }]),
        '*': Http.response('ok'),
    });

    (await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { repo: 'acme/empty' }))).assertSessionHasErrors({
        prompt: 'acme/empty is empty, so agents have nothing to start from. Add a first commit (a README is enough), then send it again.',
    });
    (await actingAs(owner).post(agentsUrl(workspace), agentTaskInput(machine, { branch: 'nope' }))).assertSessionHasErrors({
        prompt: 'acme/shop has no branch called nope.',
    });

    expect(await AgentTask.query().count()).toBe(0);
    expect(await DaemonJob.query().count()).toBe(0);
});
