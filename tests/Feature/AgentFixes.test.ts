/** tests/Feature/AgentFixesTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, testSession, travel, travelTo, withHeaders, withoutDefer, type AssertableInertia } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { type ClientRequest, Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { DiagnoseFix } from '@/server/jobs/DiagnoseFix';
import { Activity } from '@/server/models/Activity';
import { AgentFix } from '@/server/models/AgentFix';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceAiKey } from '@/server/models/WorkspaceAiKey';
import { Queue } from '@/server/queue';
import { FixActions } from '@/server/support/Fixes/FixActions';
import { FixDiagnoser } from '@/server/support/Fixes/FixDiagnoser';
import { FixRunner } from '@/server/support/Fixes/FixRunner';
import { LogStore } from '@/server/support/Logs/LogStore';

beforeEach(() => {
    config({
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
        'services.groq.key': 'gsk_test',
        'services.groq.model': 'openai/gpt-oss-120b',
    });
    withoutDefer();
});

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

async function fixWorkspace(): Promise<[Workspace, Machine]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await (await ownerOf(workspace)).forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            disk_percent: 41,
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [
                    { key: 'docker:shop', name: 'shop', kind: 'app', manager: 'docker', status: 'exited', ports: [], details: { managed: 'true', exit_code: '137' } },
                    { key: 'systemd:nginx.service', name: 'nginx', kind: 'web', manager: 'systemd', status: 'running', ports: [], details: { managed: 'true' } },
                    { key: 'systemd:cron.service', name: 'cron', kind: 'other', manager: 'systemd', status: 'running', ports: [], details: [] },
                ],
            },
        })
        .save();

    return [workspace, machine];
}

function fixUrl(workspace: Workspace, path = ''): string {
    return workspace.url() + '/fixes' + path;
}

function groqAnswer(answer: Record<string, unknown>): void {
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        'api.groq.com/*': Http.response({ choices: [{ message: { content: JSON.stringify(answer) } }] }),
    });
}

async function fixJobDone(machine: Machine, job: DaemonJob, state = 'succeeded', result: Record<string, unknown> = {}): Promise<void> {
    (
        await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson('/api/gateway/machines/' + machine.uid + '/ingest', {
            envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state, log: ['ok'], result } }],
        })
    ).assertOk();
}

const diagnose = (fix: AgentFix) => new DiagnoseFix(fix.id).handle(new FixDiagnoser());

test('asking the agent starts an investigation in the background', async () => {
    Queue.fake();
    const [workspace, machine] = await fixWorkspace();

    (await actingAs(await ownerOf(workspace)).post(fixUrl(workspace), { machine: machine.id, service: 'docker:shop', note: 'The shop is down' })).assertRedirect();

    const fix = await AgentFix.query().sole();
    expect({ state: fix.state, service_key: fix.service_key, service_name: fix.service_name, note: fix.note }).toEqual({ state: 'investigating', service_key: 'docker:shop', service_name: 'shop', note: 'The shop is down' });
    Queue.assertPushed(DiagnoseFix, (job: DiagnoseFix) => job.fixId === fix.id);
    expect(await Activity.query().where('action', 'fix.start').exists()).toBe(true);
});

test('the agent reads the logs and state, and only steps from the allowlist survive', async () => {
    const [workspace, machine] = await fixWorkspace();
    await (await LogStore.entries(workspace)).insert({
        machine_id: machine.id,
        service_key: 'docker:shop',
        service: 'shop',
        logged_at: Math.trunc(now().getTimestampMs()),
        level: 'error',
        stream: 'stderr',
        message: 'Out of memory: Killed process 4121 (node)',
    });
    groqAnswer({
        title: 'shop was killed for using too much memory',
        cause: 'The kernel killed node when it ran out of memory.',
        explanation: 'The log says `Out of memory: Killed process 4121 (node)`.',
        confidence: 'high',
        steps: [
            { type: 'start', service: 'docker:shop', why: 'Bring it back.' },
            { type: 'command', service: 'docker:shop', command: 'node --version', why: 'Check node.' },
            { type: 'reboot', service: 'docker:shop', why: 'Not allowed.' },
            { type: 'restart', service: 'systemd:cron.service', why: 'Not managed.' },
            { type: 'command', service: 'systemd:nginx.service', command: 'rm -rf /', why: 'Not a container.' },
            { type: 'restart', service: 'docker:gone', why: 'Not there.' },
        ],
    });
    const fix = await AgentFix.query().create({ workspace_id: workspace.id, machine_id: machine.id, service_key: 'docker:shop', service_name: 'shop', state: 'investigating' });

    await diagnose(fix);
    await fix.refresh();

    expect(fix.state).toBe('needs_approval');
    expect(fix.title).toBe('shop was killed for using too much memory');
    expect(fix.confidence).toBe('high');
    expect((fix.actions ?? []).map((a) => [a.type, a.service])).toEqual([
        ['start', 'docker:shop'],
        ['command', 'docker:shop'],
    ]);
    expect(((fix.evidence as Record<string, string[]>).logs[0])).toContain('Out of memory');
    expect(((fix.evidence as Record<string, Record<string, Record<string, string>>>).service.details.exit_code)).toBe('137');

    Http.assertSent((r: ClientRequest) => {
        const data = r.data() as Record<string, unknown>;
        const messages = data.messages as { content: string }[] | undefined;
        return (
            r.url().includes('api.groq.com') &&
            JSON.stringify(data.response_format) === JSON.stringify({ type: 'json_object' }) &&
            (messages?.[1]?.content ?? '').includes('Out of memory') &&
            (messages?.[0]?.content ?? '').includes('- command: Run a shell command inside a managed container')
        );
    });
});

test('no steps means nothing to run', async () => {
    const [workspace, machine] = await fixWorkspace();
    groqAnswer({ title: 'Needs a code change', cause: 'A missing setting.', explanation: 'Set DATABASE_URL.', confidence: 'medium', steps: [] });
    const fix = await AgentFix.query().create({ workspace_id: workspace.id, machine_id: machine.id, state: 'investigating' });
    await diagnose(fix);
    expect((await fix.refresh()).state).toBe('nothing_to_do');
});

test('a model that doesn’t answer says so', async () => {
    const [workspace, machine] = await fixWorkspace();
    Http.fake({ 'api.groq.com/*': Http.response('busy', 503) });
    const broken = await AgentFix.query().create({ workspace_id: workspace.id, machine_id: machine.id, state: 'investigating' });
    await diagnose(broken);
    await broken.refresh();
    expect({ state: broken.state, error: broken.error }).toEqual({ state: 'error', error: 'The model didn’t answer (503). Try again in a minute.' });
});

test('approving runs the steps one at a time as the approver, and stops at a failure', async () => {
    const [workspace, machine] = await fixWorkspace();
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const fix = await AgentFix.query().create({
        workspace_id: workspace.id,
        machine_id: machine.id,
        state: 'needs_approval',
        title: 'shop is down',
        actions: await FixActions.clean(
            [
                { type: 'start', service: 'docker:shop', why: 'a' },
                { type: 'command', service: 'docker:shop', command: 'php artisan migrate --force', why: 'b' },
                { type: 'reload', service: 'systemd:nginx.service', why: 'c' },
            ],
            machine,
        ),
    });

    (await actingAs(await ownerOf(workspace)).post(fixUrl(workspace, `/${fix.id}/approve`))).assertRedirect();
    const first = await DaemonJob.query().sole();
    expect((await fix.refresh()).state).toBe('running');
    expect(fix.decided_by).toBe(workspace.owner_id);
    expect({ kind: first.kind, service: first.service, agent_fix_id: first.agent_fix_id, user_id: first.user_id }).toEqual({ kind: 'service_action', service: 'docker:shop', agent_fix_id: fix.id, user_id: workspace.owner_id });
    expect((first.command as { job: Record<string, unknown> }).job.action).toBe('start');

    await fixJobDone(machine, first);
    const second = await DaemonJob.query().where('agent_fix_id', fix.id).where('id', '!=', first.id).sole();
    expect(second.kind).toBe('service_exec');
    expect((second.command as { job: Record<string, unknown> }).job.command).toBe('php artisan migrate --force');

    await fixJobDone(machine, second, 'succeeded', { exit_code: 1 });
    await fix.refresh();
    expect(fix.state).toBe('failed');
    expect((fix.results ?? [])[1].message).toBe('The command stopped with exit code 1.');
    expect(await DaemonJob.query().where('agent_fix_id', fix.id).count()).toBe(2);
});

test('when every step works the fix is done', async () => {
    const [workspace, machine] = await fixWorkspace();
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const fix = await AgentFix.query().create({
        workspace_id: workspace.id,
        machine_id: machine.id,
        state: 'needs_approval',
        title: 'nginx is stale',
        actions: await FixActions.clean([{ type: 'reload', service: 'systemd:nginx.service', why: 'x' }], machine),
    });

    (await actingAs(await ownerOf(workspace)).post(fixUrl(workspace, `/${fix.id}/approve`))).assertRedirect();
    await fixJobDone(machine, await DaemonJob.query().sole());

    expect((await fix.refresh()).state).toBe('fixed');
    const actions = await Activity.query().pluck<string>('action');
    expect(actions).toContain('fix.approve');
    expect(actions).toContain('fix.done');
});

test('the rest of a fix stops when the approver can no longer manage machines', async () => {
    const [workspace, machine] = await fixWorkspace();
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const admin = await UserFactory.new().create({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() });
    await workspace.members().attach(admin, { role: 'admin' });
    const fix = await AgentFix.query().create({
        workspace_id: workspace.id,
        machine_id: machine.id,
        state: 'needs_approval',
        title: 'x',
        actions: await FixActions.clean(
            [
                { type: 'restart', service: 'docker:shop', why: 'a' },
                { type: 'command', service: 'docker:shop', command: 'php artisan migrate --force', why: 'b' },
            ],
            machine,
        ),
    });

    (await actingAs(admin).post(fixUrl(workspace, `/${fix.id}/approve`))).assertRedirect();
    await workspace.members().updateExistingPivot(admin.id, { role: 'viewer' });
    await fixJobDone(machine, await DaemonJob.query().sole());

    await fix.refresh();
    expect(fix.state).toBe('failed');
    expect((fix.results ?? [])[1].message).toBe('Whoever approved it can’t act on the machine any more.');
    expect(await DaemonJob.query().where('agent_fix_id', fix.id).count()).toBe(1);
});

test('approving the same fix twice queues its first step once', async () => {
    const [workspace, machine] = await fixWorkspace();
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const fix = await AgentFix.query().create({
        workspace_id: workspace.id,
        machine_id: machine.id,
        state: 'needs_approval',
        title: 'x',
        actions: await FixActions.clean([{ type: 'restart', service: 'docker:shop', why: 'x' }], machine),
    });
    const stale = await AgentFix.query().findOrFail(fix.id);

    await FixRunner.make().approve(fix, await ownerOf(workspace));

    await expect(FixRunner.make().approve(stale, await ownerOf(workspace))).rejects.toThrow('isn’t waiting for approval any more');
    expect(await DaemonJob.query().count()).toBe(1);
});

test('approving needs machine rights and two-factor; declining runs nothing; other workspaces can’t see it', async () => {
    const [workspace, machine] = await fixWorkspace();
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const fix = await AgentFix.query().create({
        workspace_id: workspace.id,
        machine_id: machine.id,
        state: 'needs_approval',
        title: 'x',
        actions: await FixActions.clean([{ type: 'restart', service: 'docker:shop', why: 'x' }], machine),
    });

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).get(fixUrl(workspace))).assertOk();
    (await actingAs(viewer).post(fixUrl(workspace, `/${fix.id}/approve`))).assertForbidden();
    (await actingAs(viewer).post(fixUrl(workspace), { machine: machine.id })).assertForbidden();

    const owner = await ownerOf(workspace);
    await owner.forceFill({ two_factor_confirmed_at: null }).save();
    (await actingAs(owner).post(fixUrl(workspace, `/${fix.id}/approve`))).assertSessionHasErrors('approve');
    expect(await DaemonJob.query().count()).toBe(0);

    (await actingAs(owner).post(fixUrl(workspace, `/${fix.id}/decline`))).assertRedirect();
    expect((await fix.refresh()).state).toBe('declined');
    expect(await DaemonJob.query().count()).toBe(0);

    const other = (await fixWorkspace())[0];
    (await actingAs(await ownerOf(other)).post(fixUrl(other, `/${fix.id}/decline`))).assertNotFound();
});

test('the page lists what needs you and shows the selected fix', async () => {
    const [workspace, machine] = await fixWorkspace();
    await AgentFix.query().create({ workspace_id: workspace.id, machine_id: machine.id, state: 'fixed', title: 'Old one', created_at: now().subDay() });
    const waiting = await AgentFix.query().create({
        workspace_id: workspace.id,
        machine_id: machine.id,
        state: 'needs_approval',
        title: 'shop is down',
        confidence: 'high',
        actions: await FixActions.clean([{ type: 'start', service: 'docker:shop', why: 'Bring it back.' }], machine),
    });

    (await actingAs(await ownerOf(workspace)).get(fixUrl(workspace, `?fix=${waiting.id}`))).assertInertia((page: AssertableInertia) =>
        page.component('workspace/Fixes').has('fixes', 2).where('selected.title', 'shop is down').where('selected.steps.0.label', 'Start a stopped managed service').where('can.approve', true).has('machines.0.services', 3),
    );
});

test('the hour’s allowance is shown, and once it’s used the page says when you can ask again', async () => {
    Queue.fake();
    travelTo(now().setTimeOfDay(13, 0));
    const [workspace, machine] = await fixWorkspace();
    for (let i = 1; i <= 20; i++) {
        const fix = await AgentFix.query().create({ workspace_id: workspace.id, machine_id: machine.id, state: 'nothing_to_do' });
        await fix.forceFill({ created_at: now().subMinutes(58 - i) }).save();
    }

    (await actingAs(await ownerOf(workspace)).get(fixUrl(workspace))).assertInertia((page: AssertableInertia) =>
        page.where('allowance.used', 20).where('allowance.limit', 20).where('allowance.ownKey', false).where('allowance.resetsAt', now().subMinutes(57).addHour().toIso8601String()),
    );

    (await actingAs(await ownerOf(workspace)).post(fixUrl(workspace), { machine: machine.id })).assertSessionHasErrors({
        limit: 'You’ve used this hour’s 20 investigations. You can ask again at 13:03 UTC. Connect your own AI key in Settings › AI and MCP for 100 an hour.',
    });
    expect(await AgentFix.query().count()).toBe(20);
    Queue.assertNothingPushed();

    travel(4).minutes();
    (await actingAs(await ownerOf(workspace)).post(fixUrl(workspace), { machine: machine.id })).assertSessionHasNoErrors();
    expect(await AgentFix.query().count()).toBe(21);
});

test('on the workspace’s own AI key the allowance is bigger', async () => {
    Queue.fake();
    const [workspace, machine] = await fixWorkspace();
    await WorkspaceAiKey.query().create({ workspace_id: workspace.id, provider: 'anthropic', key: 'sk-ant-theirs', hint: '…eirs' });
    for (let i = 1; i <= 20; i++) {
        await AgentFix.query().create({ workspace_id: workspace.id, machine_id: machine.id, state: 'nothing_to_do' });
    }

    (await actingAs(await ownerOf(workspace)).get(fixUrl(workspace))).assertInertia((page: AssertableInertia) => page.where('allowance.limit', 100).where('allowance.ownKey', true).where('allowance.resetsAt', null));
    (await actingAs(await ownerOf(workspace)).post(fixUrl(workspace), { machine: machine.id })).assertSessionHasNoErrors();
});

test('asking many times at once is slowed down with words, not a 429', async () => {
    Queue.fake();
    const [workspace, machine] = await fixWorkspace();
    for (let i = 1; i <= 5; i++) {
        (await actingAs(await ownerOf(workspace)).post(fixUrl(workspace), { machine: machine.id })).assertSessionHasNoErrors();
    }

    (await actingAs(await ownerOf(workspace)).post(fixUrl(workspace), { machine: machine.id })).assertRedirect().assertSessionHasErrors('limit');
    const errors = testSession().get<Record<string, Record<string, string[]>>>('errors', {}) ?? {};
    expect(errors.default.limit[0].startsWith('That’s a lot at once. You can ask again in ')).toBe(true);
    expect(await AgentFix.query().count()).toBe(5);
});

test('a fix’s command output reaches only people who manage machines', async () => {
    const [workspace, machine] = await fixWorkspace();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: WorkspaceRole.Viewer });
    await AgentFix.query().create({
        workspace_id: workspace.id,
        machine_id: machine.id,
        service_key: 'docker:shop',
        service_name: 'shop',
        state: 'fixed',
        actions: [{ type: 'command', service: 'docker:shop', command: 'printenv' }],
        results: [{ state: 'succeeded', message: 'Done', log: ['$ printenv', 'DB_PASSWORD=hunter2'] }],
    });

    (await actingAs(viewer).get(fixUrl(workspace)))
        .assertDontSee('hunter2')
        .assertInertia((page: AssertableInertia) => page.where('selected.steps.0.result.state', 'succeeded').missing('selected.steps.0.result.log'));

    (await actingAs(await ownerOf(workspace)).get(fixUrl(workspace))).assertInertia((page: AssertableInertia) => page.where('selected.steps.0.result.log.1', 'DB_PASSWORD=hunter2'));
});
