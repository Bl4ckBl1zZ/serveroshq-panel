/** tests/Feature/DeploySourceTest.php */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import type { Machine } from '@/server/models/Machine';
import { DeploySource } from '@/server/models/DeploySource';
import type { Workspace } from '@/server/models/Workspace';
import { DeploySourcePacker } from '@/server/support/DeploySources/DeploySourcePacker';
import { RepositoryDetector } from '@/server/support/ServiceTemplates/RepositoryDetector';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, call, get, postJson, type TestResponse } from '@tests/harness';
import { makeZip, ownerOf } from './AppsDeploy.helpers';

function nextZip(extra: Record<string, string> = {}): Promise<Buffer> {
    return makeZip({
        'my-app/package.json': JSON.stringify({ dependencies: { next: '15.0.0', react: '19.0.0' } }),
        'my-app/app/page.tsx': 'export default function Page() { return null }',
        'my-app/node_modules/react/index.js': 'junk',
        'my-app/.env': 'SECRET=1',
        'my-app/.env.example': 'SECRET=',
        ...extra,
    });
}

/** Rewrites an entry's uncompressed size in both zip headers, like a crafted upload would. */
function lieAboutSize(bytes: Buffer, entry: string, size: number): Buffer {
    const out = Buffer.from(bytes);
    // [signature, offset of the size, offset of the name length, offset of the name]
    for (const [signature, sizeAt, lengthAt, nameAt] of [
        [Buffer.from('PK\x03\x04', 'latin1'), 22, 26, 30],
        [Buffer.from('PK\x01\x02', 'latin1'), 24, 28, 46],
    ] as const) {
        let at = -1;
        while ((at = out.indexOf(signature, at + 1)) !== -1) {
            const length = out.readUInt16LE(at + lengthAt);
            if (out.subarray(at + nameAt, at + nameAt + length).toString('utf8') === entry) out.writeUInt32LE(size, at + sizeAt);
        }
    }

    return out;
}

async function upload(workspace: Workspace, machine: Machine, bytes: Buffer): Promise<TestResponse> {
    const base = `${workspace.url()}/machines/${machine.id}/sources`;

    const start = (await postJson(base, { filename: 'my-app.zip', size: bytes.length })).assertCreated();
    const id = start.json('id') as string;

    for (let i = 0; i * 1000 < bytes.length; i++) {
        const piece = bytes.subarray(i * 1000, (i + 1) * 1000);
        (await call('POST', `${base}/${id}/chunk?offset=${i * 1000}`, {}, {}, {}, { CONTENT_TYPE: 'application/octet-stream', HTTP_ACCEPT: 'application/json' }, piece)).assertOk();
    }

    return postJson(`${base}/${id}/finish`);
}

async function ownedMachine(): Promise<[Workspace, Machine]> {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    actingAs(await ownerOf(workspace));

    return [workspace, machine];
}

test('an uploaded zip becomes a Git repository, detected as Next.js', async () => {
    const [workspace, machine] = await ownedMachine();

    const response = (await upload(workspace, machine, await nextZip())).assertOk();

    expect(response.json('template')).toBe('nextjs');
    expect(response.json('commit')).toMatch(/^[0-9a-f]{40}$/);
    expect(String(response.json('repo')).endsWith('.git')).toBe(true);

    const source = await DeploySource.query().sole();
    const files = execFileSync('git', [`--git-dir=${source.repoPath()}`, 'ls-tree', '-r', '--name-only', 'HEAD']).toString().trim();
    expect(files.split('\n').sort()).toEqual(['package.json', 'app/page.tsx', '.env.example'].sort());
    expect(fs.existsSync(source.zipPath())).toBe(false);

    fs.rmSync(source.directory(), { recursive: true, force: true });
});

test('zips that climb out of the folder are refused', async () => {
    const [workspace, machine] = await ownedMachine();

    (await upload(workspace, machine, await nextZip({ '../escape.txt': 'x' }))).assertUnprocessable().assertJsonValidationErrors('file');
});

test('zips are held to the bytes they unpack to, not the sizes their headers claim', async () => {
    const [workspace, machine] = await ownedMachine();
    app.instance(DeploySourcePacker.KEY, new DeploySourcePacker(RepositoryDetector.make(), 1024 * 1024));

    // One entry that says it's 10 bytes but inflates to 2 MB.
    const bytes = lieAboutSize(await nextZip({ 'my-app/big.txt': 'A'.repeat(2 * 1024 * 1024) }), 'my-app/big.txt', 10);

    const yauzl = await import('yauzl');
    const size = await new Promise<number>((resolve, reject) =>
        yauzl.fromBuffer(bytes, { lazyEntries: false }, (err, zip) => {
            if (err) return reject(err);
            zip.on('entry', (entry) => {
                if (entry.fileName === 'my-app/big.txt') resolve(entry.uncompressedSize);
            });
        }),
    );
    expect(size).toBe(10);

    (await upload(workspace, machine, bytes)).assertUnprocessable().assertJsonValidationErrors({ file: 'unpacks to more than' });

    const source = await DeploySource.query().sole();
    expect(fs.existsSync(source.directory() + '/work')).toBe(false);
    expect(fs.existsSync(source.repoPath())).toBe(false);

    fs.rmSync(source.directory(), { recursive: true, force: true });
});

test('zips under the limit still unpack', async () => {
    const [workspace, machine] = await ownedMachine();
    app.instance(DeploySourcePacker.KEY, new DeploySourcePacker(RepositoryDetector.make(), 1024 * 1024));

    (await upload(workspace, machine, await nextZip({ 'my-app/big.txt': 'A'.repeat(512 * 1024) }))).assertOk();

    fs.rmSync((await DeploySource.query().sole()).directory(), { recursive: true, force: true });
});

test('the repository is served for fetching only, and only while it lasts', async () => {
    const [workspace, machine] = await ownedMachine();
    (await upload(workspace, machine, await nextZip())).assertOk();
    const source = await DeploySource.query().sole();
    const url = `/api/deploy-sources/${source.token}.git`;

    const refs = (await get(`${url}/info/refs?service=git-upload-pack`)).assertOk();
    expect(refs.getContent()).toContain('# service=git-upload-pack');
    expect(refs.getContent()).toContain(source.commit);

    (await get(`${url}/info/refs?service=git-receive-pack`)).assertForbidden();

    await source.forceFill({ expires_at: now().subMinute() }).save();
    (await get(`${url}/info/refs?service=git-upload-pack`)).assertNotFound();

    fs.rmSync(source.directory(), { recursive: true, force: true });
});

test('viewers cannot upload', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    (await actingAs(viewer).postJson(`${workspace.url()}/machines/${machine.id}/sources`, { filename: 'a.zip', size: 10 })).assertForbidden();
});

test('a workspace can only upload so much in a day', async () => {
    const [workspace, machine] = await ownedMachine();
    const base = `${workspace.url()}/machines/${machine.id}/sources`;

    for (let i = 1; i <= 5; i++) {
        (await postJson(base, { filename: 'a.zip', size: DeploySource.MAX_BYTES })).assertCreated();
    }
    (await postJson(base, { filename: 'a.zip', size: 1 })).assertUnprocessable().assertJsonValidationErrors('size');

    const other = await WorkspaceFactory.new().create({ owner_id: workspace.owner_id });
    const otherMachine = await MachineFactory.new().for(other).create();
    (await postJson(`${other.url()}/machines/${otherMachine.id}/sources`, { filename: 'a.zip', size: 1 })).assertUnprocessable().assertJsonValidationErrors('size');

    await DeploySource.query().update({ created_at: now().subHours(DeploySource.KEEP_HOURS + 1) });
    (await postJson(base, { filename: 'a.zip', size: DeploySource.MAX_BYTES })).assertCreated();

    for (const source of await DeploySource.query().get()) fs.rmSync(source.directory(), { recursive: true, force: true });
});

test('uploads that stop are cleared within the hour', async () => {
    const [workspace, machine] = await ownedMachine();
    (await postJson(`${workspace.url()}/machines/${machine.id}/sources`, { filename: 'a.zip', size: 10 })).assertCreated();
    const stalled = await DeploySource.query().sole();
    fs.writeFileSync(stalled.zipPath(), 'part');

    await artisan('deploy-sources:prune').assertSuccessful();
    expect((await stalled.fresh())!.status).toBe('uploading');
    expect(fs.existsSync(stalled.zipPath())).toBe(true);

    await DeploySource.query().update({ updated_at: now().subMinutes(DeploySource.STALLED_MINUTES + 1) });
    await artisan('deploy-sources:prune').assertSuccessful();

    expect((await stalled.fresh())!.status).toBe('failed');
    expect(fs.existsSync(stalled.directory())).toBe(false);
});
