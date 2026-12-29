/** Reads that take their rows a few at a time answer the same as when they read them all at once. */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { AppVersionController } from '@/server/http/controllers/AppVersionController';
import { HttpResponse } from '@/server/http/responses';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { TrafficRollup } from '@/server/models/TrafficRollup';
import type { User } from '@/server/models/User';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { AppVersions } from '@/server/support/Deploys/AppVersions';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, postJson } from '@tests/harness';

async function deploy(machine: Machine, service: string, commit: string, minutesAgo: number, job: Record<string, unknown> = {}): Promise<DaemonJob> {
    const made = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'deploy',
        service,
        state: 'succeeded',
        log: [],
        command: { job: { type: 'deploy', service, repo: 'https://github.com/acme/shop', commit, ...job } },
    });
    await made.forceFill({ created_at: now().subMinutes(minutesAgo) }).save();
    return made;
}

test('the live version follows the newest deploy, also after an earlier one was read', async () => {
    const machine = await MachineFactory.new().create();
    await deploy(machine, 'shop', 'a'.repeat(40), 10);
    expect(await AppReleases.live(machine)).toEqual({ shop: 'a'.repeat(12) });
    expect(await AppReleases.live(machine)).toEqual({ shop: 'a'.repeat(12) });

    await deploy(machine, 'shop', 'b'.repeat(40), 5);
    await deploy(machine, 'api', 'c'.repeat(40), 5);
    AppReleases.flush();
    expect(await AppReleases.live(machine)).toEqual({ shop: 'b'.repeat(12), api: 'c'.repeat(12) });
});

test('an app’s last deploy from code is found behind many image deploys', async () => {
    const machine = await MachineFactory.new().create();
    const built = await deploy(machine, 'shop', 'a'.repeat(40), 60);
    for (let i = 0; i < 12; i++) await deploy(machine, 'shop', 'b'.repeat(40), 30 - i, { type: 'image', repo: undefined, image: 'shop:1' });
    const expected = (await DaemonJob.query().where('machine_id', machine.id).latest().get()).at(-1)!;
    expect(expected.id).toBe(built.id);
    expect((await AppVersionController.lastDeployOf(machine, 'shop'))?.id).toBe(built.id);
    expect(await AppVersions.for(machine, 'shop')).toBeDefined();
});

test('the activity export has every entry once, newest first, past one page of them', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await Activity.query().insert(Array.from({ length: 1203 }, (_, i) => ({ workspace_id: workspace.id, action: 'service.restart', subject: `unit-${i}.`, created_at: now().toDateTimeString() })));
    const owner = (await workspace.related<User>('owner'))!;
    const csv = (await actingAs(owner).get(workspace.url('/activity/export'))).getContent();
    const seen = [...csv.matchAll(/unit-(\d+)\./g)].map((m) => Number(m[1]));
    const order = [...new Set(seen)];
    expect(order).toHaveLength(1203);
    expect(order).toEqual([...order].sort((a, b) => b - a));
    expect(csv.split('\n').filter((line) => line.includes('unit-'))).toHaveLength(1203);
});

test('the newest lines of several machines are the newest of all of them', async () => {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
    const workspace = await WorkspaceFactory.new().create();
    const machines: Machine[] = [];
    for (let i = 0; i < 3; i++) {
        const machine = await MachineFactory.new().for(workspace).create();
        await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();
        machines.push(machine);
    }
    // One busy machine between two quiet ones, a few lines at a time from each.
    let n = 0;
    for (let round = 0; round < 12; round++) {
        for (const [i, count] of [2, 40, 3].entries()) {
            const lines = Array.from({ length: count }, () => ({ service: 'docker:aaa', name: 'web', ts: now().getTimestampMs(), stream: 'stdout', line: `line ${n++}` }));
            (await postJson(`/api/gateway/machines/${machines[i].uid}/ingest`, { envelopes: [{ v: 1, kind: 'logs', payload: { lines, dropped: 0 } }] }, { 'X-Gateway-Secret': 'test-gateway-secret' })).assertOk();
        }
    }
    const owner = (await workspace.related<User>('owner'))!;
    const page = (await actingAs(owner).get(workspace.url('/logs'))).assertOk();
    const shown = (JSON.stringify(page.inertiaProps()).match(/"line \d+"/g) ?? []).map((s) => Number(s.slice(6, -1)));
    const unique = [...new Set(shown)].sort((a, b) => b - a);
    expect(unique.length).toBeGreaterThan(50);
    expect(unique).toEqual(Array.from({ length: unique.length }, (_, i) => n - 1 - i));
});

test('an hour of traffic is added up per machine', async () => {
    const machines = [await MachineFactory.new().create(), await MachineFactory.new().create()];
    const hour = Math.floor(now().getTimestamp() / 3600) * 3600 - 7200;
    await TrafficRollup.query().insert(machines.flatMap((machine, i) => [0, 60, 120].map((s) => ({ machine_id: machine.id, site: 'shop', bucket: hour + s, seconds: 60, requests: 10 * (i + 1) }))));
    await TrafficRollup.rollUp();
    const hours = await TrafficRollup.query().where('seconds', 3600).orderBy('machine_id').get();
    expect(hours.map((row) => [row.machine_id, Number(row.requests)])).toEqual([[machines[0].id, 30], [machines[1].id, 60]]);
});

test('a response body given as a function is built once, when it is read', () => {
    let built = 0;
    const res = new HttpResponse(() => `body ${++built}`);
    expect(res.isEmpty()).toBe(false);
    expect(built).toBe(0);
    expect([res.body, res.body]).toEqual(['body 1', 'body 1']);
    expect(new HttpResponse('').isEmpty()).toBe(true);
    expect(new HttpResponse().isEmpty()).toBe(true);
});
