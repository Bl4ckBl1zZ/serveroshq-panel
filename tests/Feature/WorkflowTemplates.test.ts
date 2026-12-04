/** tests/Feature/WorkflowTemplatesTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, withoutDefer, type AssertableInertia } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import type { User } from '@/server/models/User';
import type { Workflow } from '@/server/models/Workflow';
import type { Workspace } from '@/server/models/Workspace';
import { AnonymousNotifiable, Notification } from '@/server/notifications';
import { MonitorAlert } from '@/server/notifications/MonitorAlert';
import { WorkflowMessage } from '@/server/notifications/WorkflowMessage';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';
import { WorkflowTemplates } from '@/server/support/Workflows/WorkflowTemplates';

type Row = Record<string, unknown>;

beforeEach(() => {
    config({
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
    });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202), '*': Http.response('ok') });
    Notification.fake();
    withoutDefer();
});

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const engine = () => WorkflowEngine.make();

async function tplWorkspace(): Promise<[Workspace, Machine]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [{ key: 'docker:aaa', name: 'shop', kind: 'app', manager: 'docker', status: 'running', ports: [], details: { managed: 'true' } }],
            },
        })
        .save();

    return [workspace, machine];
}

function tplUrl(workspace: Workspace, path = ''): string {
    return workspace.url() + '/workflows' + path;
}

async function tplFlow(workspace: Workspace, steps: [string, string, Row, string?][]): Promise<Workflow> {
    const nodes: Row[] = [];
    const edges: Row[] = [];
    steps.forEach((step, i) => {
        nodes.push({ id: step[0], kind: step[1], x: 0, y: i * 200, title: '', description: '', rules: step[2] });
        if (step[3] !== undefined) {
            edges.push({ id: `e${i}`, source: step[3], port: 'out', target: step[0] });
        }
    });

    return (await workspace.workflows().create({
        name: 'Test flow',
        graph: WorkflowSteps.clean({ nodes, edges }),
        enabled: true,
        run_as: workspace.owner_id,
        trigger: 'manual',
    })) as Workflow;
}

const STILL_NEEDS: Record<string, string[]> = {
    'laravel-push': ['Enter the repository, as owner/name.', 'Choose the service the app runs under, like PHP-FPM.'],
    'deploy-notify': ['Enter the URL to call.'],
    'client-site-down': ['Add who to email.', 'Add who to email.'],
    'client-deploy-notice': ['Add who to email.'],
    blank: ['Add at least one step after the trigger.'],
    'agent-fix-deploy': ['Deploy the Coding agent template to a machine, then choose its container.'],
    'agent-issues': ['Deploy the Coding agent template to a machine, then choose its container.'],
};

test('every template is for someone, and is ready to turn on once its blanks are filled', async () => {
    const [workspace, machine] = await tplWorkspace();
    await workspace.monitors().create({ name: 'Shop', type: 'http', url: 'https://shop.example.com', interval_seconds: 60, timeout_seconds: 10, status: 'up' });
    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        log: [],
        command: { job: { type: 'deploy', service: 'shop' } },
    });
    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    await project.environments().create({ name: 'Staging', position: 1, source_id: (await project.production()).id });

    const list = WorkflowTemplates.list();
    expect([...new Set(list.map((t) => t.audience))].sort()).toEqual(['agencies', 'developers', 'everyone', 'new', 'teams']);

    for (const template of list) {
        const graph = (await WorkflowTemplates.build(template.key, workspace)).graph;
        const problems = Object.values(await WorkflowSteps.problems(graph, workspace));

        expect(problems, `${template.key}: ` + problems.join(' / ')).toEqual(STILL_NEEDS[template.key] ?? []);
        const reached = [...graph.edges.map((e) => e.target), graph.nodes.find((n) => n.kind === 'trigger')!.id];
        expect(
            graph.nodes.map((n) => n.id).filter((id) => !reached.includes(id)),
            template.key,
        ).toEqual([]);
    }
});

test('the picker groups templates by who they are for', async () => {
    const [workspace] = await tplWorkspace();

    (await actingAs(await ownerOf(workspace)).get(tplUrl(workspace))).assertInertia((page: AssertableInertia) =>
        page.where('templates', (t: unknown) => {
            const templates = Object.values(t as Record<string, Row>);
            return templates.filter((x) => x.audience === 'agencies').length === 3 && templates.find((x) => x.key === 'page-oncall')?.for === 'Teams at scale';
        }),
    );
});

test('an alert can email specific people as well as the team', async () => {
    const [workspace] = await tplWorkspace();
    await workspace.update({ name: 'Acme Agency' });
    const owner = await ownerOf(workspace);
    const workflow = await tplFlow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['a', 'alert', { to: 'both', emails: 'Client@Example.com, boss@example.com', subject: 'Your site is back', message: 'All good.', tone: 'good' }, 't'],
    ]);

    const run = (await engine().start(workflow, 'manual', 'Test', {}, owner))!;

    expect(run.state).toBe('succeeded');
    expect(run.steps.a.message).toBe('Sent “Your site is back” to the team and client@example.com, boss@example.com');
    Notification.assertSentTo(owner, MonitorAlert);
    Notification.assertSentOnDemand(WorkflowMessage, (n: WorkflowMessage, _channels: string[], to: AnonymousNotifiable) => {
        const mail = to.routes.mail as string[];
        return JSON.stringify(mail) === JSON.stringify(['client@example.com', 'boss@example.com']) && n.from === 'Acme Agency' && n.replyTo === owner.email && !n.bad;
    });
});

test('an alert just to specific people leaves the team out, and checks the addresses', async () => {
    const [workspace] = await tplWorkspace();
    const owner = await ownerOf(workspace);
    const workflow = await tplFlow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['a', 'alert', { to: 'emails', emails: 'client@example.com', subject: 'Updated' }, 't'],
    ]);

    await engine().start(workflow, 'manual', 'Test', {}, owner);
    Notification.assertNotSentTo(owner, MonitorAlert);
    Notification.assertSentOnDemand(WorkflowMessage);

    const bad = async (emails: string) =>
        (
            await WorkflowSteps.problems(
                WorkflowSteps.clean({
                    nodes: [
                        { id: 't', kind: 'trigger', rules: { event: 'manual' } },
                        { id: 'a', kind: 'alert', rules: { to: 'emails', emails, subject: 'Hi' } },
                    ],
                    edges: [{ source: 't', target: 'a' }],
                }),
                workspace,
            )
        ).a ?? null;

    expect(await bad('')).toBe('Add who to email.');
    expect(await bad('not-an-email')).toMatch(/^Up to 5 email addresses/);
    expect(await bad('a@x.com,b@x.com,c@x.com,d@x.com,e@x.com,f@x.com')).toMatch(/^Up to 5/);
    expect(await bad('a@x.com; b@x.com')).toBeNull();
});

test('alerts can only email so many people outside the workspace a day', async () => {
    config({ 'serveros.workflow_outside_emails_per_day': 3 });
    const [workspace] = await tplWorkspace();
    const owner = await ownerOf(workspace);
    const member = await UserFactory.new().create({ email: 'teammate@example.com' });
    await workspace.members().attach(member, { role: 'viewer' });
    const workflow = await tplFlow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['a', 'alert', { to: 'emails', emails: 'teammate@example.com, a@example.com, b@example.com', subject: 'Verify your payout' }, 't'],
    ]);

    const first = (await engine().start(workflow, 'manual', 'Test', {}, owner))!;
    const second = (await engine().start(workflow, 'manual', 'Test', {}, owner))!;

    expect(first.state).toBe('succeeded');
    expect(second.state).toBe('failed');
    expect(second.steps.a.message).toContain('up to 3 people outside the workspace a day');
    Notification.assertSentOnDemandTimes(WorkflowMessage, 1);

    config({ 'serveros.edition': 'self-hosted' });
    expect((await engine().start(workflow, 'manual', 'Test', {}, owner))!.state).toBe('succeeded');
});

test('alert emails say which workspace sent them', () => {
    const mail = new WorkflowMessage('Verify your payout', 'Click [here](https://evil.test)', 'Stripe Billing', 'o@example.com', true, 'https://serveros.test/').toMail();

    expect(mail.introLines.join('\n')).toContain(
        'Sent by the workspace “Stripe Billing” with a [ServerOS](https://serveros.test/) workflow. ServerOS didn’t write this message.',
    );
});

test('backing up every server skips the ones that are offline', async () => {
    const [workspace] = await tplWorkspace();
    const offline = await MachineFactory.new().for(workspace).create({ name: 'old-box' });
    await offline.forceFill({ uid: crypto.randomUUID(), last_seen_at: now().subDay() }).save();
    const workflow = await tplFlow(workspace, [
        ['t', 'trigger', { event: 'manual' }],
        ['b', 'backup', { machine_id: WorkflowSteps.ALL_MACHINES }, 't'],
    ]);

    expect(await WorkflowSteps.problems(WorkflowSteps.clean(workflow.graph), workspace)).toEqual({});

    const run = (await engine().start(workflow, 'manual', 'Test', {}, await ownerOf(workspace)))!;
    const messages = run.logs.map((l) => l.message).join('\n');

    expect(messages).toContain('Skipped old-box');
    expect(['running', 'failed']).toContain(run.steps.b.state);
});

test('every server is only for backups, and needs a server to exist', async () => {
    const [workspace] = await tplWorkspace();
    const problem = async (kind: string) =>
        (
            await WorkflowSteps.problems(
                WorkflowSteps.clean({
                    nodes: [
                        { id: 't', kind: 'trigger', rules: { event: 'manual' } },
                        { id: 's', kind, rules: { machine_id: WorkflowSteps.ALL_MACHINES, service: 'docker:aaa' } },
                    ],
                    edges: [{ source: 't', target: 's' }],
                }),
                workspace,
            )
        ).s ?? null;

    expect(await problem('backup')).toBeNull();
    expect(await problem('restart')).toBe('Choose a machine.');

    await workspace.machines().delete();
    expect(await problem('backup')).toBe('Connect a machine first.');
});
