/** tests/Feature/AppVersionTest.php */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { AppVersionController } from '@/server/http/controllers/AppVersionController';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { DaemonJob } from '@/server/models/DaemonJob';
import { DeploySource } from '@/server/models/DeploySource';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { DeploySourcePacker } from '@/server/support/DeploySources/DeploySourcePacker';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';
import { commandRequests, fakeGateway, makeZip, ownerOf } from './AppsDeploy.helpers';

type Bag = Record<string, unknown>;

async function deployedApp(): Promise<[Workspace, Machine, string, DaemonJob, DeploySource]> {
    fakeGateway();

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();
    const url = `${workspace.url()}/machines/${machine.id}`;

    const last = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'deploy',
        service: 'tallyplate',
        state: 'succeeded',
        log: [],
        command: {
            job: {
                type: 'deploy',
                service: 'tallyplate',
                repo: 'https://serveros.test/api/deploy-sources/old.git',
                commit: 'a'.repeat(40),
                env: { DATABASE_URL: 'postgres://app@172.17.0.1/app' },
                domains: ['unemployment66.com'],
                files: { '.env.production.local': 'PUBLIC_URL=https://unemployment66.com' },
            },
        },
    });

    const source = new DeploySource({ token: Str.random(48), filename: 'tallyplate.zip', size: 10, expires_at: now().addDay() });
    source.workspace().associate(workspace);
    await source.forceFill({ user_id: workspace.owner_id, status: 'ready', commit: 'b'.repeat(40) }).save();

    return [workspace, machine, url, last, source];
}

function sentCommands(): Bag[] {
    return commandRequests().map((request) => JSON.parse(request.body()) as Bag);
}

test('a new version redeploys with the last settings and the new code', async () => {
    const [workspace, , url, last, source] = await deployedApp();

    const jobId = (await actingAs(await ownerOf(workspace)).postJson(`${url}/apps/tallyplate/versions`, { source: source.token })).assertAccepted().json('jobId');

    const sent = sentCommands();
    expect(sent).toHaveLength(1);
    const job = (sent[0].command as Bag).job as Bag;
    expect(sent[0].id).toBe(jobId);
    expect(job.repo).toBe(source.repoUrl());
    expect(job.commit).toBe(source.commit);
    expect(job.env).toEqual(((last.command as Bag).job as Bag).env);
    expect(job.domains).toEqual(['unemployment66.com']);
    expect(job.files).toEqual({ '.env.production.local': 'PUBLIC_URL=https://unemployment66.com' });
});

test('the service page knows which deploy is behind a container', async () => {
    const [, machine, , last] = await deployedApp();

    expect((await AppVersionController.lastDeploy(machine, '/serveros-tallyplate-' + 'a'.repeat(12)))?.id).toBe(last.id);
    expect(await AppVersionController.lastDeploy(machine, 'postgres')).toBeNull();
});

test('expired uploads, other workspaces and viewers are refused', async () => {
    const [workspace, , url, , source] = await deployedApp();
    const owner = await ownerOf(workspace);

    await source.forceFill({ expires_at: now().subMinute() }).save();
    (await actingAs(owner).postJson(`${url}/apps/tallyplate/versions`, { source: source.token })).assertUnprocessable().assertJsonValidationErrors('source');

    await source.forceFill({ expires_at: now().addDay() }).save();
    (await actingAs(owner).postJson(`${url}/apps/not-deployed/versions`, { source: source.token })).assertNotFound();

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).postJson(`${url}/apps/tallyplate/versions`, { source: source.token })).assertForbidden();

    Http.assertNothingSent();
});

async function liveUpload(workspace: Workspace, last: DaemonJob): Promise<DeploySource> {
    const source = new DeploySource({ token: Str.random(48), filename: 'tallyplate.zip', size: 10, expires_at: now().addDay() });
    source.workspace().associate(workspace);
    await source.forceFill({ user_id: workspace.owner_id }).save();
    fs.mkdirSync(source.directory(), { recursive: true });

    fs.writeFileSync(source.zipPath(), await makeZip({ 'app/package.json': JSON.stringify({ dependencies: { next: '15.0.0' } }) }));
    await DeploySourcePacker.make().pack(source);

    const job = { ...(((last.command as Bag).job as Bag) ?? {}), repo: source.repoUrl(), commit: source.commit };
    await last.forceFill({ command: { job } }).save();

    return (await source.fresh())!;
}

test('an app moves to a new domain with the same code, and its settings can move too', async () => {
    const [workspace, , url, last] = await deployedApp();
    const source = await liveUpload(workspace, last);
    const before = source.commit!;

    expect(AppVersionController.mentions((await last.fresh())!)).toEqual(['PUBLIC_URL']);

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/apps/tallyplate/domain`, { domain: 'https://shop.example.com/', move_settings: true })).assertAccepted();

    const sent = sentCommands();
    expect(sent).toHaveLength(1);
    const job = (sent[0].command as Bag).job as Bag & { files: Record<string, string> };

    const tree = (commit: string): string => execFileSync('git', [`--git-dir=${source.repoPath()}`, 'rev-parse', `${commit}^{tree}`]).toString().trim();
    expect(job.commit).not.toBe(before);
    expect(tree(String(job.commit))).toBe(tree(before));
    expect((await source.fresh())!.commit).toBe(job.commit);
    expect(job.domains).toEqual(['shop.example.com']);
    expect(job.files['.env.production.local']).toBe('PUBLIC_URL=https://shop.example.com');

    fs.rmSync(source.directory(), { recursive: true, force: true });
});

test('a domain change needs the uploaded code to still be there', async () => {
    const [workspace, , url] = await deployedApp();

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/apps/tallyplate/domain`, { domain: 'shop.example.com' })).assertUnprocessable().assertJsonValidationErrors('domain');

    Http.assertNothingSent();
});

test('pruning keeps the upload a live app was built from', async () => {
    const [workspace, , , last, spare] = await deployedApp();
    const live = await liveUpload(workspace, last);
    await live.forceFill({ expires_at: now().subHour() }).save();
    await spare.forceFill({ expires_at: now().subHour() }).save();

    await artisan('deploy-sources:prune').assertSuccessful();

    expect((await live.fresh())?.expires_at.isFuture()).toBe(true);
    expect(await spare.fresh()).toBeNull();

    fs.rmSync(live.directory(), { recursive: true, force: true });
});
