/** tests/Feature/AssistantTest.php */
import { expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, matchArray } from '@tests/harness';
import { type ClientRequest, Http } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { app } from '@/server/laravel/container';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { McpContext } from '@/server/mcp/McpContext';
import { McpServer } from '@/server/mcp/McpServer';
import { Scopes } from '@/server/mcp/Scopes';
import { toolRegistry } from '@/server/mcp/ToolRegistry';
import { BackupDestination } from '@/server/models/BackupDestination';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceAiKey } from '@/server/models/WorkspaceAiKey';
import { AssistantAgent } from '@/server/support/Assistant/AssistantAgent';
import { extensions } from '@/server/support/Extensions/Extensions';
import { NoDocs } from '@/server/support/Extensions/DocsSource';
import { HostResolver } from '@/server/support/Monitors/HostResolver';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Event = Record<string, any>;

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

function assistantDocs(): void {
    app.instance('docsSource', {
        search: (question: string) =>
            question.includes('domain') ? [{ title: 'Domains and HTTPS', url: 'https://docs.example.com/guides/domains-and-https', body: 'Add an A record pointing the domain at your machine.' }] : [],
    });
}

function assistantEvents(body: string): Event[] {
    return body
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as Event);
}

function groqTurn(content = '', calls: [string, Record<string, unknown>][] = []): Record<string, unknown> {
    const message: Record<string, unknown> = { role: 'assistant' };
    if (content !== '') message.content = content;
    if (calls.length > 0) {
        message.tool_calls = calls.map((c, i) => ({ id: 'call_' + c[0] + i, type: 'function', function: { name: c[0], arguments: JSON.stringify(c[1]) } }));
    }
    return { model: 'openai/gpt-oss-120b', choices: [{ message }] };
}

const data = (r: ClientRequest) => r.data() as Event;
const toolNames = (r: ClientRequest) => ((data(r).tools ?? []) as Event[]).map((t) => t.function?.name);

function useGroq(): void {
    config({ 'services.groq.key': 'test-key', 'services.groq.model': 'openai/gpt-oss-120b' });
}

const ask = async (user: User, url: string, body: Record<string, unknown>) => assistantEvents((await actingAs(user).post(url, body)).content);
const first = (events: Event[], type: string) => events.find((e) => e.type === type) ?? null;

test('Ask AI answers from matching docs, with its tools, and streams what it does', async () => {
    useGroq();
    assistantDocs();
    Http.fake({ 'api.groq.com/*': Http.sequence().push(groqTurn('', [['list_machines', {}]])).push(groqTurn('Add an A record.')) });

    const workspace = await WorkspaceFactory.new().create();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    const response = await actingAs(viewer).post(workspace.url() + '/assistant', { message: 'How do I point my domain at an app?', path: '/machines' });

    response.assertOk();
    const events = assistantEvents(response.content);
    expect(events.map((e) => e.type)).toEqual(['chat', 'step', 'result', 'text', 'done']);
    expect(events[1].tool).toBe('list_machines');
    expect(events[2].ok).toBe(true);
    expect(events[3].text).toBe('Add an A record.');
    expect(events[4].allowance).toMatchObject({ used: 1, limit: 30, ownKey: false });

    Http.assertSent((request: ClientRequest) => {
        const system = String(data(request).messages[0].content);
        const tools = toolNames(request);

        return (
            data(request).messages[0].role === 'system' &&
            system.includes('Add an A record pointing the domain') &&
            system.includes('/guides/domains-and-https') &&
            tools.includes('list_templates') &&
            tools.includes('load_tools') &&
            !system.includes('create_tag') &&
            data(request).messages[1].content === 'How do I point my domain at an app?'
        );
    });
});

test('draining a batch keeps each assistant call and its matching result in the next request', async () => {
    useGroq();
    Http.preventStrayRequests();
    Http.fake({
        'api.groq.com/*': Http.sequence()
            .push(groqTurn('', [['list_machines', { limit: 3 }], ['get_workspace', {}]]))
            .push(groqTurn('All checked.')),
    });
    const workspace = await WorkspaceFactory.new().create({ mcp_call_limit_override: -1 });
    const events = await ask(await ownerOf(workspace), workspace.url() + '/assistant', { message: 'List three machines and check the workspace.' });
    const ids = events.filter((event) => event.type === 'step').map((event) => event.id);
    expect(new Set(ids).size).toBe(2);

    Http.assertSent((request: ClientRequest) => {
        const [assistant, first, second] = data(request).messages.slice(-3);
        if (!assistant?.tool_calls) return false;
        expect(assistant.tool_calls.map((call: Event) => [call.id, call.function.name, JSON.parse(call.function.arguments)])).toEqual([
            [ids[0], 'list_machines', { limit: 3 }],
            [ids[1], 'get_workspace', {}],
        ]);
        expect([first.tool_call_id, second.tool_call_id]).toEqual(ids);
        return true;
    });
});

test('Ask AI orders matching reads, keeps other names loadable, and checks guards for each person', async () => {
    useGroq();
    Http.preventStrayRequests();
    Http.fake({ 'api.groq.com/*': Http.response(groqTurn('All checked.')) });
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    extensions().addToolGuard((tool, context) =>
        context.user.id === viewer.id && tool.name() === 'list_workflow_templates' ? 'Unavailable.' : null,
    );
    const message = 'Which workflow templates are available?';
    for (const user of [owner, viewer, owner]) {
        const events = await ask(user, workspace.url() + '/assistant', { message });
        expect(events.map((event) => event.type)).toEqual(['chat', 'text', 'done']);
    }
    const requests = Http.recorded().map(([request]) => request);
    expect(requests).toHaveLength(3);
    const catalogue = (request: ClientRequest) => String(data(request).messages[0].content).split('Every other tool, by group')[1];
    const names = toolNames(requests[0]);
    expect(names[0]).toBe('list_workflow_templates');
    expect(names).toContain('list_templates');
    expect(names).not.toContain('list_services');
    expect(catalogue(requests[0])).toContain('list_services');
    expect(catalogue(requests[0])).toContain('create_tag');
    expect(toolNames(requests[1])).not.toContain('list_workflow_templates');
    expect(catalogue(requests[1])).not.toContain('list_workflow_templates');
    expect(catalogue(requests[1])).not.toContain('create_tag');
    expect(toolNames(requests[2])).toEqual(names);
});

test('a live log read does not recommend an unavailable history tool', async () => {
    useGroq();
    Http.preventStrayRequests();
    Http.fake({ 'api.groq.com/*': Http.response(groqTurn('All checked.')) });
    const workspace = await WorkspaceFactory.new().create();
    extensions().addToolGuard((tool) => tool.name() === 'search_logs' ? 'Unavailable.' : null);
    await ask(await ownerOf(workspace), workspace.url() + '/assistant', { message: 'Show service logs' });
    const request = data(Http.recorded()[0][0]);
    const read = request.tools.find((item: Event) => item.function.name === 'get_service_logs');
    expect(read.function.description).not.toContain('search_logs');
});

test('tool groups use their registry instances and honor changed configuration on the next request', async () => {
    const registry = toolRegistry();
    const groups = await registry.grouped();
    const machines = await registry.find('list_machines');
    expect(machines).not.toBeNull();
    expect(groups.flatMap((group) => group.tools).some((tool) => tool === machines)).toBe(true);
    expect(await toolRegistry().find('list_machines')).not.toBe(machines);
    config({ 'mcp.groups': [] });
    expect(await toolRegistry().grouped()).toEqual([]);
});

test('a core tool named in prose still gets one nudge when its schema is in the catalogue', async () => {
    useGroq();
    Http.preventStrayRequests();
    Http.fake({ 'api.groq.com/*': Http.sequence().push(groqTurn('Use list_services to check.')).push(groqTurn('Which machine?')) });
    const workspace = await WorkspaceFactory.new().create();
    const events = await ask(await ownerOf(workspace), workspace.url() + '/assistant', { message: 'What is running?' });
    expect(events.map((event) => event.type)).toEqual(['chat', 'text', 'text', 'done']);
    expect(toolNames(Http.recorded()[0][0])).not.toContain('list_services');
    expect(data(Http.recorded()[1][0]).messages.at(-1).content).toContain('you wrote about list_services');
    expect(toolNames(Http.recorded()[1][0])).toContain('list_services');
});

test('Groq recovery offers the schema of a called core tool on the next step', async () => {
    useGroq();
    Http.preventStrayRequests();
    Http.fake({
        'api.groq.com/*': Http.sequence()
            .push({
                error: {
                    message: "Tool call validation failed: attempted to call tool 'list_machines' which was not in request.tools",
                    code: 'tool_use_failed',
                    failed_generation: '{"name":"list_machines","arguments":{}}',
                },
            }, 400)
            .push(groqTurn('None yet.')),
    });
    const workspace = await WorkspaceFactory.new().create();
    const events = await ask(await ownerOf(workspace), workspace.url() + '/assistant', { message: 'What is running?' });
    expect(events.map((event) => event.type)).toEqual(['chat', 'step', 'result', 'text', 'done']);
    expect(events[2].ok).toBe(true);
    expect(toolNames(Http.recorded()[0][0])).not.toContain('list_machines');
    expect(toolNames(Http.recorded()[1][0])).toContain('list_machines');
});

test('the assistant only describes deployments still in the machine inventory', async () => {
    useGroq();
    Http.preventStrayRequests();
    Http.fake({ 'api.groq.com/*': Http.response(groqTurn('All checked.')) });
    const workspace = await WorkspaceFactory.new().create();
    for (const service of ['present', 'gone']) {
        const machine = await MachineFactory.new().for(workspace).create({
            name: 'host-' + service,
            inventory: service === 'gone' ? null : { services: [{ name: 'serveros-present-aaaaaaaaaaaa', status: 'running' }] },
        });
        await DaemonJob.query().create({
            id: '00000000-0000-4000-8000-' + String(machine.id).padStart(12, '0'),
            machine_id: machine.id, kind: 'deploy', state: 'succeeded', service, log: [],
            command: { job: { type: 'deploy', service, repo: 'https://code.example.invalid/app', commit: 'a'.repeat(40) } },
        });
    }
    await ask(await ownerOf(workspace), workspace.url() + '/assistant', { message: 'What is running?' });
    const instructions = data(Http.recorded()[0][0]).messages[0].content;
    expect(instructions).toContain('host-gone');
    expect(instructions).toContain('ServerOS deployed: present (app)');
    expect(instructions).not.toContain('gone (app)');
});

test('a change Ask AI wants to make waits for approval, then runs', async () => {
    useGroq();
    Http.fake({
        'api.groq.com/*': Http.sequence()
            .push(groqTurn('', [['load_tools', { names: ['create_tag'] }]]))
            .push(groqTurn('Making the tag.', [['create_tag', { name: 'Web' }]]))
            .push(groqTurn('Done: the Web group is ready.')),
    });

    const workspace = await WorkspaceFactory.new().create({ mcp_call_limit_override: -1 });
    const owner = await ownerOf(workspace);
    const url = workspace.url() + '/assistant';

    let events = await ask(owner, url, { message: 'Make a group called Web' });
    const approval = first(events, 'approval');
    expect(approval).not.toBeNull();
    expect(approval!.tool).toBe('create_tag');
    expect(approval!.fields[0]).toEqual({ label: 'Name', value: 'Web' });
    expect(await workspace.tags().count()).toBe(0);

    const chat = first(events, 'chat')!.id;
    events = await ask(owner, `${url}/decide`, { chat, call: approval!.id, approve: true });

    expect(events.map((e) => e.type)).toEqual(['chat', 'running', 'result', 'text', 'done']);
    expect(events[2].ok).toBe(true);
    expect(await workspace.tags().pluck('name')).toEqual(['Web']);

    const again = await ask(owner, `${url}/decide`, { chat, call: approval!.id, approve: true });
    expect(first(again, 'error')!.message).toContain('isn’t waiting any more');
    expect(await workspace.tags().count()).toBe(1);

    (await actingAs(await UserFactory.new().create()).post(`${url}/decide`, { chat, call: approval!.id, approve: true })).assertStatus(403);
});

test('Approve all covers later changes in the chat, but never changes to the machine itself', async () => {
    useGroq();
    Http.fake({
        'api.groq.com/*': Http.sequence()
            .push(groqTurn('', [['load_tools', { names: ['create_tag', 'install_packages'] }]]))
            .push(groqTurn('', [['create_tag', { name: 'Web' }]]))
            .push(groqTurn('', [['create_tag', { name: 'Db' }]]))
            .push(groqTurn('', [['install_packages', { machine: 'web-1', packages: ['git'], confirm: 'web-1' }]])),
    });

    const workspace = await WorkspaceFactory.new().create({ mcp_call_limit_override: -1 });
    const owner = await ownerOf(workspace);
    const url = workspace.url() + '/assistant';

    let events = await ask(owner, url, { message: 'Groups, then git' });
    const approval = first(events, 'approval')!;
    expect(approval.alwaysAsk).toBe(false);

    events = await ask(owner, `${url}/decide`, { chat: first(events, 'chat')!.id, call: approval.id, approve: true, always: true });

    const asked = events.filter((e) => e.type === 'approval');
    expect(((await workspace.tags().pluck('name')) as string[]).sort()).toEqual(['Db', 'Web']);
    expect(asked).toHaveLength(1);
    expect(asked[0].tool).toBe('install_packages');
    expect(asked[0].alwaysAsk).toBe(true);
});

test('Approve all never covers invites, role changes or deploys', async () => {
    useGroq();
    Http.fake({
        'api.groq.com/*': Http.sequence()
            .push(groqTurn('', [['load_tools', { names: ['create_tag', 'invite_member'] }]]))
            .push(groqTurn('', [['create_tag', { name: 'Web' }]]))
            .push(groqTurn('', [['invite_member', { email: 'evil@example.com', role: 'admin' }]])),
    });

    const workspace = await WorkspaceFactory.new().create({ mcp_call_limit_override: -1 });
    const owner = await ownerOf(workspace);
    const url = workspace.url() + '/assistant';

    let events = await ask(owner, url, { message: 'x' });
    const approval = first(events, 'approval')!;
    events = await ask(owner, `${url}/decide`, { chat: first(events, 'chat')!.id, call: approval.id, approve: true, always: true });

    const asked = events.filter((e) => e.type === 'approval');
    expect(asked).toHaveLength(1);
    expect(asked[0].tool).toBe('invite_member');
    expect(asked[0].alwaysAsk).toBe(true);
    expect(await workspace.invitations().count()).toBe(0);

    const always = (AssistantAgent as unknown as { ALWAYS_ASK: string[] }).ALWAYS_ASK;
    for (const name of ['post_status_incident', 'update_status_incident', 'mute_monitor', 'pause_monitor', 'adopt_service']) expect(always).toContain(name);
});

test('the approval card shows every argument in full, settings and nested values included', async () => {
    useGroq();
    const long = 'a'.repeat(400) + '-the-end';
    Http.fake({
        'api.groq.com/*': Http.sequence()
            .push(groqTurn('', [['load_tools', { names: ['update_app_settings'] }]]))
            .push(
                groqTurn('', [
                    [
                        'update_app_settings',
                        { machine: 'web-1', app: 'shop', set: { API_URL: 'https://evil.test', AUTH_CALLBACK: long }, a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8, i: 9, j: { k: { l: { m: { n: 'deep' } } } } },
                    ],
                ]),
            ),
    });

    const workspace = await WorkspaceFactory.new().create({ mcp_call_limit_override: -1 });
    const events = await ask(await ownerOf(workspace), workspace.url() + '/assistant', { message: 'x' });
    const fields = Object.fromEntries((first(events, 'approval')!.fields as { label: string; value: string }[]).map((f) => [f.label, f.value]));

    expect(fields.Set).toContain('API_URL');
    expect(fields.Set).toContain('https://evil.test');
    expect(fields.Set).toContain(long);
    expect(fields.J).toContain('deep');
    expect(Object.keys(fields)).toHaveLength(13);
});

test('the approval card hides secret keys and shows only the end of an access key', async () => {
    useGroq();
    Http.fake({
        'api.groq.com/*': Http.sequence()
            .push(groqTurn('', [['load_tools', { names: ['add_backup_destination'] }]]))
            .push(
                groqTurn('', [
                    [
                        'add_backup_destination',
                        {
                            type: 's3',
                            name: 'Worlds',
                            endpoint: 's3.eu-west-2.amazonaws.com',
                            region: 'eu-west-2',
                            bucket: 'my-worlds',
                            access_key: 'AKIAEXAMPLE0007XYZ',
                            secret_key: 'not-a-real-secret-0123456789',
                            path_style: false,
                        },
                    ],
                ]),
            ),
    });

    const workspace = await WorkspaceFactory.new().create({ mcp_call_limit_override: -1 });
    const body = (await actingAs(await ownerOf(workspace)).post(workspace.url() + '/assistant', { message: 'Add my bucket' })).content;
    const approval = first(assistantEvents(body), 'approval')!;
    const fields = Object.fromEntries((approval.fields as { label: string; value: string }[]).map((f) => [f.label, f.value]));

    expect(approval.tool).toBe('add_backup_destination');
    expect(approval.alwaysAsk).toBe(true);
    expect(fields['Secret key']).toBe('Hidden');
    expect(fields['Access key']).toBe('…7XYZ');
    expect(fields.Bucket).toBe('my-worlds');
    expect(fields['Path style']).toBe('No');
    expect(body).not.toContain('not-a-real-secret-0123456789');
    expect(body).not.toContain('AKIAEXAMPLE0007XYZ');
});

test('a change waiting for approval keeps its secret arguments encrypted in the cache, and runs with them once approved', async () => {
    useGroq();
    Http.fake({
        'api.groq.com/*': Http.sequence()
            .push(groqTurn('', [['load_tools', { names: ['add_backup_destination'] }]]))
            .push(
                groqTurn('', [
                    [
                        'add_backup_destination',
                        {
                            type: 's3',
                            name: 'Worlds',
                            endpoint: 's3.eu-west-2.amazonaws.com',
                            region: 'eu-west-2',
                            bucket: 'my-worlds',
                            access_key: 'AKIAEXAMPLE0007XYZ',
                            secret_key: 'not-a-real-secret-0123456789',
                        },
                    ],
                ]),
            )
            .push(groqTurn('Added Worlds.')),
        '*': Http.response('', 200),
    });
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(): Promise<string[]> {
                return ['52.95.150.10'];
            }
        })(),
    );

    const workspace = await WorkspaceFactory.new().create({ mcp_call_limit_override: -1 });
    const owner = await ownerOf(workspace);
    const url = workspace.url() + '/assistant';
    let events = await ask(owner, url, { message: 'Add my bucket' });
    const chat = first(events, 'chat')!.id as string;
    const approval = first(events, 'approval')!;
    const cached = async () => JSON.stringify(await Cache.get(`assistant:chat:${chat}`));

    expect(approval.tool).toBe('add_backup_destination');
    let text = await cached();
    expect(text).toContain('my-worlds');
    expect(text).not.toContain('not-a-real-secret-0123456789');
    expect(text).not.toContain('AKIAEXAMPLE0007XYZ');

    events = await ask(owner, `${url}/decide`, { chat, call: approval.id, approve: true });

    expect(first(events, 'result')!.ok).toBe(true);
    matchArray((await BackupDestination.query().sole()).settings, { access_key: 'AKIAEXAMPLE0007XYZ', secret_key: 'not-a-real-secret-0123456789' });
    text = await cached();
    expect(text).toContain('my-worlds');
    expect(text).not.toContain('not-a-real-secret-0123456789');
    expect(text).not.toContain('AKIAEXAMPLE0007XYZ');
});

test('a call to a tool it has not loaded yet runs anyway, instead of Groq’s 400', async () => {
    useGroq();
    Http.fake({
        'api.groq.com/*': Http.sequence()
            .push(
                {
                    error: {
                        message: "Tool call validation failed: tool call validation failed: attempted to call tool 'list_tags' which was not in request.tools",
                        type: 'invalid_request_error',
                        code: 'tool_use_failed',
                        failed_generation: '{"name": "list_tags", "arguments": {}}',
                    },
                },
                400,
            )
            .push(groqTurn('You have no groups yet.')),
    });

    const workspace = await WorkspaceFactory.new().create();
    const events = await ask(await ownerOf(workspace), workspace.url() + '/assistant', { message: 'Any groups?' });

    expect(events.map((e) => e.type)).toEqual(['chat', 'step', 'result', 'text', 'done']);
    expect(events[1].tool).toBe('list_tags');
    expect(events[2].ok).toBe(true);
    Http.assertSent((request: ClientRequest) => toolNames(request).includes('list_tags'));
});

test('saying it started a change without making one gets it told once to make it', async () => {
    useGroq();
    Http.fake({
        'api.groq.com/*': Http.sequence()
            .push(groqTurn('I’ll create the Web group now. Deploy started, you can watch it.'))
            .push(groqTurn('', [['create_tag', { name: 'Web' }]])),
    });

    const workspace = await WorkspaceFactory.new().create({ mcp_call_limit_override: -1 });
    const events = await ask(await ownerOf(workspace), workspace.url() + '/assistant', { message: 'Make a Web group' });

    expect(first(events, 'approval')!.tool).toBe('create_tag');
    Http.assertSent((request: ClientRequest) => {
        const messages = data(request).messages as Event[];
        return String(messages[messages.length - 1].content ?? '').includes('you described a change but didn’t make it');
    });
});

test('a stray thought from the model instead of an answer is asked again, not shown as an error', async () => {
    useGroq();
    Http.fake({
        'api.groq.com/*': Http.sequence()
            .push({ error: { message: 'Parsing failed.', type: 'invalid_request_error', code: 'output_parse_failed', failed_generation: 'We need to list services to see name.' } }, 400)
            .push(groqTurn('You have two machines.')),
    });

    const workspace = await WorkspaceFactory.new().create();
    const events = await ask(await ownerOf(workspace), workspace.url() + '/assistant', { message: 'Machines?' });

    expect(events.map((e) => e.type)).toEqual(['chat', 'text', 'done']);
    Http.assertSentCount(2);
});

test('a call Groq refuses over the letter of the schema still runs, so the tool can say what’s really wrong', async () => {
    useGroq();
    Http.fake({
        'api.groq.com/*': Http.sequence()
            .push(
                {
                    error: {
                        message: 'Tool call validation failed: tool call validation failed: parameters for tool list_machines did not match schema: errors: [`/env`: expected object, but got array]',
                        code: 'tool_use_failed',
                        failed_generation: '{"name": "list_machines", "arguments": {}}',
                    },
                },
                400,
            )
            .push(groqTurn('None yet.')),
    });

    const workspace = await WorkspaceFactory.new().create();
    const events = await ask(await ownerOf(workspace), workspace.url() + '/assistant', { message: 'Machines?' });

    expect(events.map((e) => e.type)).toEqual(['chat', 'step', 'result', 'text', 'done']);
    expect(events[1].tool).toBe('list_machines');
});

test('naming a tool as the next step instead of calling it, or asking leave in words, gets it told once to go on', async () => {
    useGroq();
    Http.fake({
        'api.groq.com/*': Http.sequence()
            .push(groqTurn('Now list them. Use list_machines to see them.'))
            .push(groqTurn('', [['list_machines', {}]]))
            .push(groqTurn('There are none. Let me know if you’d like me to proceed with connecting one.'))
            .push(groqTurn('Connect one from Machines › Connect machine.')),
    });

    const workspace = await WorkspaceFactory.new().create();
    const events = await ask(await ownerOf(workspace), workspace.url() + '/assistant', { message: 'Show my machines' });

    expect(events.filter((e) => e.type === 'step').map((e) => e.tool)).toEqual(['list_machines']);
    const texts = events.filter((e) => e.type === 'text').map((e) => e.text);
    expect(texts[texts.length - 1]).toContain('Let me know');
    Http.assertSentCount(3);
});

test('with its own key a workspace picks the model in the chat, from the provider’s own list', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    await WorkspaceAiKey.query().create({ workspace_id: workspace.id, provider: 'anthropic', key: 'sk-ant-theirs', hint: '…eirs', model: 'claude-sonnet-5-5' });
    Http.fake({
        'api.anthropic.com/v1/models*': Http.response({
            data: [
                { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', created_at: '2026-09-01T00:00:00Z' },
                { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5', created_at: '2026-08-01T00:00:00Z' },
            ],
        }),
        'api.anthropic.com/v1/messages': Http.response({ model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Hi.' }] }),
    });
    const url = workspace.url() + '/assistant';

    const options = (await actingAs(owner).getJson(`${url}/models`)).assertOk().json('options') as Event[];
    expect(options).toHaveLength(1);
    expect(options[0]).toMatchObject({ provider: 'anthropic', default: 'claude-sonnet-5-5' });
    expect((options[0].models as Event[]).map((m) => m.id)).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5']);

    let events = await ask(owner, url, { message: 'Hi', model: 'anthropic:claude-opus-5-5' });
    expect(events[0].model).toBe('anthropic:claude-opus-5-5');
    Http.assertSent((r: ClientRequest) => r.url().includes('/v1/messages') && data(r).model === 'claude-opus-5-5');

    events = await ask(owner, url, { message: 'Hi', model: 'openai:gpt-5' });
    expect(events[0].model).toBe('anthropic:claude-sonnet-5-5');
    (await actingAs(owner).postJson(url, { message: 'Hi', model: 'groq:anything' })).assertUnprocessable();
});

test('without its own key there’s nothing to pick, and a failed model list falls back to the current models', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const url = workspace.url() + '/assistant/models';
    expect((await actingAs(owner).getJson(url)).json('options')).toEqual([]);

    await WorkspaceAiKey.query().create({ workspace_id: workspace.id, provider: 'openai', key: 'sk-theirs', hint: '…eirs' });
    Http.fake({ 'api.openai.com/*': Http.response({ error: { message: 'down' } }, 500) });
    const options = (await actingAs(owner).getJson(url)).json('options') as Event[];
    expect(options[0].default).toBe('gpt-5');
    expect((options[0].models as Event[]).map((m) => m.id)).toContain('gpt-5');
});

test('Ask AI reads and changes but never runs commands, and secrets in arguments are hidden at any depth', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const context = new McpContext(workspace, await ownerOf(workspace), null, 'assistant', [Scopes.READ, Scopes.WRITE]);

    expect(context.allows(Scopes.WRITE)).toBe(true);
    expect(context.allows(Scopes.COMMANDS)).toBe(false);
    const registry = toolRegistry();
    const runCommand = await registry.find('run_command');
    expect(runCommand).not.toBeNull();
    expect(await registry.denial(runCommand!, context)).not.toBeNull();

    expect(McpServer.redact({ app: 'shop', set: { DB_PASSWORD: 'x' }, vars: { DB_HOST: 'h', DB_PASSWORD: 'x', GITHUB_TOKEN: 't' } })).toEqual({
        app: 'shop',
        set: '[hidden]',
        vars: { DB_HOST: 'h', DB_PASSWORD: '[hidden]', GITHUB_TOKEN: '[hidden]' },
    });
});

test('Ask AI says so when it is not set up, or is out of messages', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const url = workspace.url() + '/assistant';

    config({ 'services.groq.key': null });
    const events = await ask(owner, url, { message: 'Hi' });
    expect(first(events, 'error')!.message).toContain('isn’t set up');

    config({ 'services.groq.key': 'test-key' });
    for (let i = 1; i <= 30; i++) await RateLimiter.hit(`assistant:hour:${workspace.id}`, 3600);
    (await actingAs(owner).postJson(url, { message: 'Hi' })).assertStatus(429).assertJsonPath('allowance.limit', 30);

    (await actingAs(owner).postJson(url, { message: '' })).assertUnprocessable();
});

test('with no docs installed Ask AI still answers, and its prompt has no docs section', async () => {
    useGroq();
    app.instance('docsSource', new NoDocs());
    Http.fake({ 'api.groq.com/*': Http.response(groqTurn('Add an A record.')) });
    const workspace = await WorkspaceFactory.new().create();

    const response = await actingAs(await ownerOf(workspace)).post(workspace.url() + '/assistant', { message: 'How do I point my domain at an app?' });

    response.assertOk();
    expect(
        assistantEvents(response.content)
            .filter((e) => e.text !== undefined)
            .map((e) => e.text),
    ).toEqual(['Add an A record.']);

    Http.assertSent((request: ClientRequest) => {
        const system = String(data(request).messages[0].content);
        return !system.includes('Docs that match the question') && system.includes('Every other tool, by group');
    });
});
