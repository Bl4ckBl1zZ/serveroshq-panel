/** tests/Feature/WorkflowAgentTest.php */
import crypto, { generateKeyPairSync } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { config, postJson, Storage, travel, withHeaders, withoutDefer } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { Factory, Http, type Request as ClientRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceAiKey } from '@/server/models/WorkspaceAiKey';
import { Notification } from '@/server/notifications';
import { MonitorAlert } from '@/server/notifications/MonitorAlert';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { AgentSpec } from '@/server/support/Workflows/AgentSpec';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import { WorkflowSteps, type Graph } from '@/server/support/Workflows/WorkflowSteps';
import { WorkflowTemplates } from '@/server/support/Workflows/WorkflowTemplates';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeEach(() => {
    config({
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
        'api.github.com/users/serveros%5Bbot%5D': Http.response({ login: 'serveros[bot]', id: 339015915, type: 'Bot' }),
        '*': Http.response('ok'),
    });
    Notification.fake();
    withoutDefer();
});

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const engine = () => WorkflowEngine.make();
const envOf = (job: DaemonJob) => ((job.command as Row).job as Row).env as Row;
/** The env as sent to the gateway, with the secrets that daemon_jobs never keeps. */
const sentEnvOf = (job: DaemonJob): Row | undefined =>
    Http.recorded()
        .map(([r]) => r)
        .filter((r) => r.url().endsWith('/commands'))
        .map((r) => JSON.parse(r.body()) as Row)
        .find((body) => body.id === job.id)?.command.job.env;
const graphOf = (workflow: Workflow) => workflow.graph as unknown as Graph;

async function agentWorkspace(): Promise<[Workspace, Machine]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await (await ownerOf(workspace)).forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'acme', account_type: 'Organization' });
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
                    { key: 'systemd:nginx.service', name: 'nginx', kind: 'web', manager: 'systemd', status: 'running', ports: [], details: { managed: 'true' } },
                ],
            },
        })
        .save();

    return [workspace, machine];
}

async function agentFlow(workspace: Workspace, machine: Machine, agent: Row = {}, trigger: Row = { event: 'manual' }): Promise<Workflow> {
    const graph = WorkflowSteps.clean({
        nodes: [
            { id: 't', kind: 'trigger', x: 0, y: 0, title: '', description: '', rules: trigger },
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
                    prompt: 'Fix the failing build of {{service}}.',
                    repo: 'acme/shop',
                    branch: 'main',
                    pull_request: true,
                    minutes: 15,
                    ...agent,
                },
            },
            { id: 'tell', kind: 'alert', x: 0, y: 400, title: '', description: '', rules: { subject: 'Agent: {{agent.pr}}', message: '{{agent.summary}}', tone: 'good' } },
        ],
        edges: [
            { id: 'e1', source: 't', port: 'out', target: 'fix' },
            { id: 'e2', source: 'fix', port: 'out', target: 'tell' },
        ],
    });

    return (await workspace.workflows().create({
        name: 'Fix builds',
        graph,
        enabled: true,
        run_as: workspace.owner_id,
        trigger: trigger.event,
    })) as Workflow;
}

async function agentJobDone(machine: Machine, job: DaemonJob, log: string[], exit = 0, state = 'succeeded'): Promise<void> {
    (
        await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson('/api/gateway/machines/' + machine.uid + '/ingest', {
            envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state, log, result: { exit_code: exit } } }],
        })
    ).assertOk();
}

/** str_split($s, $n). */
const split = (value: string, size: number): string[] => {
    const out: string[] = [];
    for (let i = 0; i < value.length; i += size) out.push(value.slice(i, i + size));
    return out.length > 0 ? out : [''];
};

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

function agentChangeLog(files: { path: string; mode: string; content: string | null }[], base: string): string[] {
    const payload = gzipSync(Buffer.from(JSON.stringify({ base, files }))).toString('base64');
    const chunks = split(payload, 40);

    return [
        '::serveros-model:: claude-haiku-5-5',
        '::serveros-stat:: 2 files changed, 1 insertion(+), 1 deletion(-)',
        '::serveros-summary::',
        'Pinned left-pad.',
        '::serveros-changes:: ' + sha256(payload) + ' ' + chunks.length,
        ...chunks.map((c) => '::serveros-change:: ' + c),
    ];
}

function githubFakes(base: string, tokens: Row | ((r: ClientRequest) => unknown)): void {
    Http.swap(new Factory());
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        'api.github.com/app/installations/42/access_tokens': typeof tokens === 'function' ? tokens : Http.response(tokens),
        [`api.github.com/repos/acme/shop/git/commits/${base}`]: Http.response({ sha: base, tree: { sha: 'basetree' } }),
        'api.github.com/repos/acme/shop/git/blobs': Http.response({ sha: 'blob1' }, 201),
        'api.github.com/repos/acme/shop/git/trees': Http.response({ sha: 'tree2' }, 201),
        'api.github.com/repos/acme/shop/git/commits': Http.response({ sha: 'commit3' }, 201),
        'api.github.com/repos/acme/shop/git/refs': Http.response({ ref: 'x' }, 201),
        'api.github.com/repos/acme/shop/pulls': Http.response({ html_url: 'https://github.com/acme/shop/pull/9' }, 201),
        '*': Http.response('ok'),
    } as never);
}

test('an agent step runs in its container with the prompt, the repo and a read-only token, all handed in by name', async () => {
    const [workspace, machine] = await agentWorkspace();
    const workflow = await agentFlow(workspace, machine);

    expect(await WorkflowSteps.problems(graphOf(workflow), workspace)).toEqual({});

    const run = (await engine().start(workflow, 'manual', 'Run by hand', { service: 'shop' }, await ownerOf(workspace)))!;
    const job = await DaemonJob.query().sole();
    const command = job.command as Row;
    const spec = command.job as Row;

    expect(run.steps.fix.state).toBe('running');
    expect(run.steps.fix.timeout).toBe(20);
    expect(job.only(['kind', 'service', 'workflow_node'])).toEqual({ kind: 'service_exec', service: 'docker:agent1', workflow_node: 'fix' });
    expect(command.timeout_secs).toBe(15 * 60 + 60);
    expect(spec.timeout_secs).toBe(15 * 60);
    expect(spec.command).toBe('exec sh -c "$SERVEROS_AGENT_SCRIPT" serveros-agent');
    expect(spec.env.SERVEROS_AGENT_SCRIPT).toBe(AgentSpec.script());
    expect(spec.env.SERVEROS_AGENT_KIND).toBe('claude');
    expect(spec.env.SERVEROS_AGENT_REPO).toBe('acme/shop');
    expect(spec.env.SERVEROS_AGENT_BRANCH).toBe('main');
    expect(spec.env.SERVEROS_AGENT_PR_BRANCH).toBe(`serveros/agent-${run.id}-fix`);
    expect(spec.env.SERVEROS_AGENT_TITLE).toBe('Fix builds: changes from the agent');
    expect(spec.env).not.toHaveProperty('SERVEROS_GH_TOKEN');
    expect(sentEnvOf(job)?.SERVEROS_GH_TOKEN).toBe('ghs_write_token');
    expect(spec.env.SERVEROS_AGENT_HANDOFF).toBe('1');
    expect(spec.env.SERVEROS_AGENT_RUN).toBe(`Fix builds, run #${run.id}`);
    expect(spec.env.SERVEROS_AGENT_PROMPT).toMatch(/^Fix the failing build of shop\./);
    expect(spec.env.SERVEROS_AGENT_PROMPT).toContain('ServerOS pushes a branch and opens a pull request');

    Http.assertSent(
        (r: ClientRequest) =>
            r.url().endsWith('/access_tokens') &&
            JSON.stringify(r.data().permissions) === JSON.stringify({ contents: 'read', metadata: 'read' }) &&
            JSON.stringify(r.data().repositories) === JSON.stringify(['shop']),
    );
    Http.assertNotSent((r: ClientRequest) => r.url().endsWith('/access_tokens') && (r.data().permissions?.contents ?? null) === 'write');

    const script = AgentSpec.script();
    expect(script).toContain('env -u GIT_TOKEN -u SERVEROS_GH_TOKEN -u GH_TOKEN');
    expect(script).not.toContain('export GIT_TOKEN');
    expect(script).not.toContain('push -q origin');
    expect(script).toContain('core.hooksPath=/dev/null');
});

test('ServerOS opens the agent’s pull request itself, so no token that can write ever goes to the machine', async () => {
    const [workspace, machine] = await agentWorkspace();
    const base = 'a'.repeat(40);
    githubFakes(base, (r: ClientRequest) => Http.response({ token: (r.data().permissions?.contents ?? null) === 'write' ? 'ghs_write' : 'ghs_read' }));
    const workflow = await agentFlow(workspace, machine, { check: 'npm test' });
    const run = (await engine().start(workflow, 'manual', 'Run by hand', {}, await ownerOf(workspace)))!;
    const job = await DaemonJob.query().sole();

    expect(JSON.stringify(job.command)).not.toContain('ghs_write');
    expect(JSON.stringify(job.command)).not.toContain('ghs_read');
    expect(sentEnvOf(job)?.SERVEROS_GH_TOKEN).toBe('ghs_read');

    await agentJobDone(
        machine,
        job,
        agentChangeLog(
            [
                { path: 'package.json', mode: '100644', content: Buffer.from('{}\n').toString('base64') },
                { path: 'old.txt', mode: '100644', content: null },
            ],
            base,
        ),
    );

    await run.refresh();
    expect(run.state).toBe('succeeded');
    expect(run.steps.fix.message).toBe('Opened https://github.com/acme/shop/pull/9 (Claude Code, claude-haiku-5-5)');
    expect(run.steps.fix.pr).toBe('https://github.com/acme/shop/pull/9');

    Http.assertSent((r: ClientRequest) => r.url().endsWith('/git/blobs') && r.hasHeader('Authorization', 'Bearer ghs_write') && r.data().content === Buffer.from('{}\n').toString('base64'));
    Http.assertSent(
        (r: ClientRequest) =>
            r.url().endsWith('/git/trees') &&
            r.data().base_tree === 'basetree' &&
            JSON.stringify(r.data().tree) ===
                JSON.stringify([
                    { path: 'package.json', mode: '100644', type: 'blob', sha: 'blob1' },
                    { path: 'old.txt', mode: '100644', type: 'blob', sha: null },
                ]),
    );
    Http.assertSent(
        (r: ClientRequest) =>
            r.url().endsWith('/git/commits') &&
            r.method() === 'POST' &&
            JSON.stringify(r.data().parents) === JSON.stringify([base]) &&
            String(r.data().message).startsWith('Fix builds: changes from the agent'),
    );
    Http.assertSent((r: ClientRequest) => r.url().endsWith('/git/refs') && r.data().ref === `refs/heads/serveros/agent-${run.id}-fix` && r.data().sha === 'commit3');
    Http.assertSent(
        (r: ClientRequest) =>
            r.url().endsWith('/pulls') &&
            r.data().base === 'main' &&
            r.data().head === `serveros/agent-${run.id}-fix` &&
            String(r.data().body).includes('Pinned left-pad.') &&
            String(r.data().body).includes('npm test') &&
            String(r.data().body).includes('2 files changed'),
    );
    Notification.assertSentTo(await ownerOf(workspace), MonitorAlert, (n: MonitorAlert) => n.subject === 'Agent: https://github.com/acme/shop/pull/9');
});

test('without the GitHub App on the repository, the agent pushes with the container’s own token as before', async () => {
    const [workspace, machine] = await agentWorkspace();
    Http.swap(new Factory());
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        'api.github.com/app/installations/42/access_tokens': Http.response(
            { message: 'There is at least one repository that does not exist or is not accessible to the parent installation.' },
            422,
        ),
        '*': Http.response('ok'),
    });
    await engine().start(await agentFlow(workspace, machine), 'manual', 'Run by hand', {}, await ownerOf(workspace));
    const env = envOf(await DaemonJob.query().sole());

    expect(env).not.toHaveProperty('SERVEROS_AGENT_HANDOFF');
    expect(env).not.toHaveProperty('SERVEROS_GH_TOKEN');
    expect(env.SERVEROS_AGENT_PR_BRANCH).toMatch(/^serveros\/agent-/);
});

test('the agent’s summary can’t pass itself off as the change ServerOS sends back', () => {
    expect(AgentSpec.script().split('head -c 6000 "$ctl/out.txt" | grep -v \'^::serveros-\' | head -n 200').length - 1).toBe(2);
});

test('a change that comes back damaged, or touches .git, opens no pull request', async () => {
    const [workspace, machine] = await agentWorkspace();
    const workflow = await agentFlow(workspace, machine);
    await engine().start(workflow, 'manual', 'Run by hand', {}, await ownerOf(workspace));
    const job = await DaemonJob.query().sole();

    const log = agentChangeLog([{ path: '.git/hooks/pre-commit', mode: '100755', content: Buffer.from('x').toString('base64') }], 'a'.repeat(40));
    await agentJobDone(machine, job, log);

    const run = await WorkflowRun.query().sole();
    expect(run.state).toBe('failed');
    expect(run.steps.fix.message).toContain('in a form ServerOS can’t read');
    Http.assertNotSent((r: ClientRequest) => r.url().includes('/pulls') || r.url().includes('/git/'));

    const broken = agentChangeLog([{ path: 'a.txt', mode: '100644', content: Buffer.from('x').toString('base64') }], 'a'.repeat(40));
    broken.pop();
    let thrown: unknown = null;
    try {
        AgentSpec.changes(new DaemonJob({ log: broken }));
    } catch (e) {
        thrown = e;
    }
    expect(thrown).toBeInstanceOf(RuntimeException);
    expect((thrown as Error).message).toContain('whole');
});

test('the workspace’s AI key only goes to agents in workflows last saved by an owner or admin', async () => {
    const [workspace, machine] = await agentWorkspace();
    await WorkspaceAiKey.query().create({ workspace_id: workspace.id, provider: 'anthropic', key: 'sk-ant-theirs', hint: '…eirs' });
    const member = await UserFactory.new().create({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() });
    await workspace.members().attach(member, { role: 'member' });
    const workflow = await agentFlow(workspace, machine);
    await workflow.update({ run_as: member.id });

    await engine().start((await workflow.fresh())!, 'manual', 'Run by hand', {}, member);
    const withheld = await DaemonJob.query().sole();
    const env = envOf(withheld);
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(sentEnvOf(withheld)).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(env.SERVEROS_AGENT_KEY_WITHHELD).toBe('1');
    expect(AgentSpec.script()).toContain('only goes to workflows last saved by an owner or admin');

    await workflow.update({ run_as: workspace.owner_id });
    travel(5).minutes();
    await machine.forceFill({ last_seen_at: now() }).save();
    await engine().start((await workflow.fresh())!, 'manual', 'Run by hand', {}, await ownerOf(workspace));
    const jobs = (await DaemonJob.query().latest('created_at').get()) as DaemonJob[];
    expect(jobs.every((j) => !JSON.stringify(j.command).includes('sk-ant-theirs'))).toBe(true);
    const withKey = jobs.find((j) => sentEnvOf(j)?.ANTHROPIC_API_KEY !== undefined);
    expect(withKey ? sentEnvOf(withKey)!.ANTHROPIC_API_KEY : null).toBe('sk-ant-theirs');
});

test('the model, setup and check go to the agent, and the prompt asks it to pass the check', async () => {
    const [workspace, machine] = await agentWorkspace();
    const workflow = await agentFlow(workspace, machine, { model: 'haiku', setup: 'npm ci', check: 'npm test' });
    await engine().start(workflow, 'manual', 'Run by hand', {}, await ownerOf(workspace));
    const env = envOf(await DaemonJob.query().sole());

    expect(env).toMatchObject({ SERVEROS_AGENT_MODEL: 'haiku', SERVEROS_AGENT_SETUP: 'npm ci', SERVEROS_AGENT_CHECK: 'npm test' });
    expect(env.SERVEROS_AGENT_PROMPT).toContain('run `npm test` and make it pass');
});

test('a failed check keeps the agent’s summary but not the error line', () => {
    const job = new DaemonJob({
        log: ['Checking: npm test', '::serveros-summary::', 'Changed i to 0.', "::serveros-error:: The check failed after the agent's change, so no pull request was opened."],
    });

    expect(AgentSpec.outcome(job)).toMatchObject({
        summary: 'Changed i to 0.',
        error: "The check failed after the agent's change, so no pull request was opened.",
        pr: null,
        model: null,
    });
});

test('when the agent finishes, its pull request and summary go to the run and to later steps', async () => {
    const [workspace, machine] = await agentWorkspace();
    const workflow = await agentFlow(workspace, machine);
    await engine().start(workflow, 'manual', 'Run by hand', {}, await ownerOf(workspace));
    const job = await DaemonJob.query().sole();

    await agentJobDone(machine, job, [
        'Cloning acme/shop at main',
        'Running Claude Code for up to 15 minutes',
        '::serveros-model:: claude-haiku-5-5',
        '::serveros-pr:: https://github.com/acme/shop/pull/7',
        '::serveros-summary::',
        'The build failed because composer.lock was out of date.',
        'I ran composer update --lock.',
    ]);

    const run = await WorkflowRun.query().sole();
    expect(run.state).toBe('succeeded');
    expect(run.steps.fix.state).toBe('succeeded');
    expect(run.steps.fix.message).toBe('Opened https://github.com/acme/shop/pull/7 (Claude Code, claude-haiku-5-5)');
    expect(run.steps.fix.model).toBe('claude-haiku-5-5');
    expect(run.steps.fix.pr).toBe('https://github.com/acme/shop/pull/7');
    expect(run.steps.fix.summary).toBe('The build failed because composer.lock was out of date.\nI ran composer update --lock.');
    expect(run.logs.map((l) => l.message)).toContain('The build failed because composer.lock was out of date.');

    Notification.assertSentTo(await ownerOf(workspace), MonitorAlert, (n: MonitorAlert) => n.subject === 'Agent: https://github.com/acme/shop/pull/7');
});

test('an agent that fails leaves by failed with what its script said', async () => {
    const [workspace, machine] = await agentWorkspace();
    const workflow = await agentFlow(workspace, machine);
    await engine().start(workflow, 'manual', 'Run by hand', {}, await ownerOf(workspace));
    const job = await DaemonJob.query().sole();

    await agentJobDone(machine, job, ["::serveros-error:: Set ANTHROPIC_API_KEY (or CLAUDE_CODE_OAUTH_TOKEN) on the agent's service."], 1);

    const run = await WorkflowRun.query().sole();
    expect(run.state).toBe('failed');
    expect(run.steps.fix.state).toBe('failed');
    expect(run.steps.fix.message).toBe("Set ANTHROPIC_API_KEY (or CLAUDE_CODE_OAUTH_TOKEN) on the agent's service.");
    expect(run.steps).not.toHaveProperty('tell');
});

test('after a failed deploy, the agent works in the app’s own repository with the end of its build log', async () => {
    const [workspace, machine] = await agentWorkspace();
    const deploy = (await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'failed',
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop.git', commit: 'a'.repeat(40) } },
        log: ['Step 4/9 : RUN npm ci', 'npm ERR! missing: left-pad@1.3.0'],
        error: { message: 'The build failed' },
    })) as DaemonJob;
    const workflow = await agentFlow(workspace, machine, { repo: WorkflowSteps.FROM_TRIGGER }, { event: 'deploy.finished', outcome: 'failed' });

    expect(await WorkflowSteps.problems(graphOf(workflow), workspace)).toEqual({});

    await engine().start(workflow, 'deploy.finished', 'shop on web-1 failed to deploy', {
        machine_id: machine.id,
        machine: 'web-1',
        service: 'shop',
        outcome: 'failed',
        job_id: deploy.id,
    });
    const env = envOf(await DaemonJob.query().where('kind', 'service_exec').sole());

    expect(env.SERVEROS_AGENT_REPO).toBe('acme/shop');
    expect(env.SERVEROS_AGENT_PROMPT).toContain('The deploy job the trigger was about ended failed: The build failed');
    expect(env.SERVEROS_AGENT_PROMPT).toContain('npm ERR! missing: left-pad@1.3.0');
    expect(env.SERVEROS_AGENT_PROMPT).toContain('- Machine: web-1');
});

test('an agent step says what it needs before it can be turned on', async () => {
    const [workspace, machine] = await agentWorkspace();
    const problem = async (rules: Row, trigger: Row = { event: 'manual' }) =>
        (await WorkflowSteps.problems(graphOf(await agentFlow(workspace, machine, rules, trigger)), workspace)).fix ?? null;

    expect(await problem({})).toBeNull();
    expect(await problem({ service: 'systemd:nginx.service' })).toBe('Choose the agent’s container, like one from the Coding agent template.');
    expect(await problem({ prompt: '  ' })).toBe('Write what the agent should do.');
    expect(await problem({ agent: 'gpt' })).toBe('Choose Claude Code, Codex or OpenCode.');
    expect(await problem({ repo: 'not a repo' })).toBe('Enter the repository, as owner/name.');
    expect(await problem({ repo: '', pull_request: true })).toBe('Choose a repository for the pull request.');
    expect(await problem({ repo: '', pull_request: false })).toBeNull();
    expect(await problem({ repo: WorkflowSteps.FROM_TRIGGER })).toBe('Only a “deploy finishes” trigger has a repository to work in; enter one as owner/name.');
    expect(await problem({ minutes: 90 })).toBe('Give it between 5 and 60 minutes.');
    expect(await problem({ model: 'opus; rm -rf /' })).toBe('That isn’t a model name, like opus or gpt-5-codex.');
    expect(await problem({ repo: '', pull_request: false, check: 'npm test' })).toBe('Setup and check commands run in the repository: choose one.');

    expect(WorkflowSteps.hasCommand(graphOf(await agentFlow(workspace, machine)))).toBe(true);
});

test('the agent templates find the Coding agent container', async () => {
    const [workspace, machine] = await agentWorkspace();

    for (const key of ['agent-fix-deploy', 'agent-issues']) {
        const graph = (await WorkflowTemplates.build(key, workspace)).graph;
        const agent = graph.nodes.find((n) => n.kind === 'agent')!;

        expect(agent.rules).toMatchObject({ machine_id: machine.id, service: 'docker:agent1', pull_request: true });
    }

    expect(await WorkflowSteps.problems((await WorkflowTemplates.build('agent-fix-deploy', workspace)).graph, workspace)).toEqual({});
    expect(await WorkflowSteps.problems((await WorkflowTemplates.build('agent-issues', workspace)).graph, workspace)).toEqual({});
});

test('a labelled GitHub issue sent to the webhook becomes the agent’s task, in the issue’s repository', async () => {
    const [workspace] = await agentWorkspace();
    const built = await WorkflowTemplates.build('agent-issues', workspace);
    const workflow = (await workspace.workflows().create({ name: built.name, graph: built.graph, enabled: true, run_as: workspace.owner_id, trigger: 'webhook' })) as Workflow;

    const issue = {
        action: 'labeled',
        label: { name: 'agent' },
        issue: { number: 12, title: 'Dark mode toggle forgets its setting', body: 'It resets on reload.' },
        repository: { full_name: 'acme/shop', default_branch: 'develop' },
    };
    const token = workflow.rotateWebhook();
    await workflow.save();
    (await postJson('/api/hooks/workflows/' + token, issue)).assertStatus(202);

    const env = envOf(await DaemonJob.query().sole());
    expect(env.SERVEROS_AGENT_REPO).toBe('acme/shop');
    expect(env.SERVEROS_AGENT_BRANCH).toBe('develop');
    expect(env.SERVEROS_AGENT_TITLE).toBe('Fix #12: Dark mode toggle forgets its setting');
    expect(env.SERVEROS_AGENT_PROMPT).toContain('#12 Dark mode toggle forgets its setting\n\nIt resets on reload.');

    travel(10).minutes();
    (await postJson('/api/hooks/workflows/' + token, { ...issue, action: 'opened' })).assertStatus(202);
    expect(await WorkflowRun.query().count()).toBe(2);
    expect(await DaemonJob.query().count()).toBe(1);
});

/**
 * A real JPEG, as the agent's browser saves one (320x200, solid blue, quality 70: what the PHP
 * test draws with GD), and the log lines that carry it back.
 */
const SHOT_JPEG = '/9j/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCADIAUADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAUH/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AgQGkJ4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/9k=';

function agentShotLog(name: string, parts = 0): string[] {
    const payload = SHOT_JPEG;
    const chunks = split(payload, 400);

    return [`::serveros-shot:: ${name}.jpg ` + sha256(payload) + ' ' + (parts || chunks.length), ...chunks.map((c) => '::serveros-shot-part:: ' + c)];
}

test('screenshots the agent took of its change go in the pull request and on its page; damaged ones are dropped', async () => {
    config({ 'filesystems.disks.public.url': 'https://serveros.test/storage' });
    Storage.fake('public');
    const [workspace, machine] = await agentWorkspace();
    const base = 'a'.repeat(40);
    githubFakes(base, { token: 'ghs_write' });
    const run = (await engine().start(await agentFlow(workspace, machine), 'manual', 'Run by hand', {}, await ownerOf(workspace)))!;
    const job = await DaemonJob.query().sole();

    await agentJobDone(machine, job, [
        ...agentShotLog('Checkout_total'),
        ...agentShotLog('Cut_short', 99),
        '::serveros-shot:: not-an-image.jpg ' + sha256(Buffer.from('hello').toString('base64')) + ' 1',
        '::serveros-shot-part:: ' + Buffer.from('hello').toString('base64'),
        ...agentChangeLog([{ path: 'cart.js', mode: '100644', content: Buffer.from('x\n').toString('base64') }], base),
    ]);

    await run.refresh();
    const shots = run.steps.fix.shots as { name: string; url: string }[];
    expect(run.state).toBe('succeeded');
    expect(shots).toHaveLength(1);
    expect(shots[0].name).toBe('Checkout total');
    expect(shots[0].url).toMatch(new RegExp('^https://serveros\\.test/storage/agent-shots/' + run.id + '/'));
    expect(Storage.disk('public').allFiles('agent-shots/' + run.id)).toHaveLength(1);
    Http.assertSent((r: ClientRequest) => r.url().endsWith('/pulls') && String(r.data().body).includes('<img src="' + shots[0].url + '" alt="Checkout total" width="640">'));
});

test('the agent gets a browser when its container has one, and sends back what it took as itself', () => {
    const script = AgentSpec.script();
    expect(script).toContain('serveros-browser');
    expect(script).toContain('node -e \'require("playwright")\'');
    expect(script).toContain('run_agent node -e');
    expect(script).toContain('st.isFile()');
    expect(script).toContain('slice(-3)');
});
