/** tests/Feature/LogSkipTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { LogSkipRules } from '@/server/support/Logs/LogSkipRules';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, postJson } from '@tests/harness';

beforeEach(() => {
    config({ 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ ok: true }) });
});

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

async function skipMachine(version = 'v0.1.1-pre.22'): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'Box' });
    await machine.forceFill({ uid: crypto.randomUUID(), certificate_serial: crypto.randomBytes(6).toString('hex'), daemon_version: version, last_seen_at: now() }).save();

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}`];
}

test('saving skip rules tidies them, tells the daemon and records it', async () => {
    const [workspace, machine, url] = await skipMachine();
    const owner = await ownerOf(workspace);

    (
        await actingAs(owner).put(`${url}/log-skip`, {
            services: ['wings', ' ptero-* ', '', 'wings'],
            patterns: [
                { service: '', pattern: 'password=\\S+' },
                { service: 'nginx*', pattern: '^\\d+\\.' },
                { service: 'x', pattern: '  ' },
            ],
        })
    ).assertSessionHasNoErrors();

    const rules = {
        services: ['wings', 'ptero-*'],
        patterns: [
            { service: null, pattern: 'password=\\S+' },
            { service: 'nginx*', pattern: '^\\d+\\.' },
        ],
    };
    Http.assertSent(
        (request) =>
            request.url().endsWith(`/machines/${machine.uid}/control`) &&
            (request.data().control as Record<string, unknown>).type === 'reconfigure' &&
            JSON.stringify((request.data().control as Record<string, unknown>).log_skip) === JSON.stringify(rules),
    );
    expect((await machine.fresh())!.log_skip).toEqual(rules);

    const activity = await Activity.query().where('action', 'machine.log_skip').sole();
    expect(activity.meta).toEqual({ services: 2, patterns: 2 });
    expect(await ActivityLine.sentence(activity)).toContain('changed which logs never leave Box');

    (await actingAs(owner).get(`${url}/settings`)).assertInertia((page) => page.where('logSkip.rules', rules).where('logSkip.available', true));
});

for (const [label, pattern] of [
    ["('(unclosed')", '(unclosed'],
    ["('foo(?=bar)')", 'foo(?=bar)'],
    ["('(?<!x)y')", '(?<!x)y'],
    ["('(a)\\1')", '(a)\\1'],
    ["('aaaaaaaaaaaaaaaaaaaaaaaaaaaaa…aaaaaa')", 'a'.repeat(301)],
]) {
    test(`patterns the daemon can’t run are turned down with data set "${label}"`, async () => {
        const [workspace, machine, url] = await skipMachine();

        (await actingAs(await ownerOf(workspace)).put(`${url}/log-skip`, { services: [], patterns: [{ service: null, pattern }] })).assertSessionHasErrors('patterns.0.pattern');
        Http.assertNothingSent();
        expect((await machine.fresh())!.log_skip).toBeNull();
    });
}

test('an old daemon can’t be given rules', async () => {
    const [workspace, , url] = await skipMachine('v0.1.1-pre.21');
    const owner = await ownerOf(workspace);

    (await actingAs(owner).put(`${url}/log-skip`, { services: ['wings'], patterns: [] })).assertSessionHasErrors('services');
    Http.assertNothingSent();
    (await actingAs(owner).get(`${url}/settings`)).assertInertia((page) => page.where('logSkip.available', false).where('logSkip.rules', LogSkipRules.none()));
});

test('the daemon reports its rules when it connects', async () => {
    const [, machine] = await skipMachine();
    const hello = async (extra: Record<string, unknown>) =>
        (
            await postJson(
                '/api/gateway/hello',
                {
                    serial: machine.certificate_serial,
                    hello: { machine_id: machine.uid, daemon_version: 'v0.1.1-pre.22', supported_majors: [1], facts: { hostname: 'box' }, ...extra },
                },
                { 'X-Gateway-Secret': 'test-gateway-secret' },
            )
        ).assertOk();

    await hello({ log_skip: { services: ['wings'], patterns: [{ service: null, pattern: 'x' }, { bad: true }] } });
    expect((await machine.fresh())!.log_skip).toEqual({ services: ['wings'], patterns: [{ service: null, pattern: 'x' }] });

    await hello({});
    expect(((await machine.fresh())!.log_skip as { services: string[] }).services).toEqual(['wings']);
});
