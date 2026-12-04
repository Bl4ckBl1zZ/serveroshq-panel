/** tests/Feature/AccountMenuTest.php */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, test } from 'vitest';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, config } from '@tests/harness';

let versionFile: string | null = null;

afterEach(() => {
    if (versionFile !== null) {
        fs.rmSync(versionFile, { force: true });
        versionFile = null;
    }
});

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

test('the account menu shows the panel version an install runs', async () => {
    versionFile = path.join(os.tmpdir(), 'serveros-version' + randomBytes(6).toString('hex'));
    fs.writeFileSync(versionFile, '1.11.5\n');
    config({ 'serveros.updates.version_file': versionFile });
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).get(workspace.url() + '/')).assertInertia((page) => page.where('panelVersion', '1.11.5').etc());
});

test('the account menu says dev for a build without a version', async () => {
    config({ 'serveros.updates.version_file': path.join(os.tmpdir(), 'serveros-no-version-' + randomBytes(6).toString('hex')) });
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).get(workspace.url() + '/')).assertInertia((page) => page.where('panelVersion', 'dev').etc());
});

test('the account menu knows the person’s role in the workspace', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).get(workspace.url() + '/')).assertInertia((page) => page.where('workspaceAccess.role', 'owner').etc());
});
