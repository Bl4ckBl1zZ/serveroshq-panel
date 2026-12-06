/** tests/Feature/PanelCaTest.php (upstream ced9e11d) */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, config, get } from '@tests/harness';
import { config as configValue } from '@/server/laravel/config';
import { AddMachine } from '@/server/mcp/tools/Machine/AddMachine';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { basicConstraints, buildCertificate, phpRequestName, toPem } from '@/server/support/daemon/x509';

let dir: string;
let cert: string;
let key: string;

beforeEach(() => {
    config({ 'daemon.install_ready': true });
    dir = path.join(os.tmpdir(), 'serveros-panel-ca-' + randomBytes(5).toString('hex'));
    fs.mkdirSync(dir, { mode: 0o755 });

    // A self-signed CA, like Caddy's local one.
    const pair = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
    const name = phpRequestName('Caddy Local Authority');
    cert = toPem(
        buildCertificate({
            serial: randomBytes(16),
            issuer: name,
            subject: name,
            publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }),
            days: 3650,
            extensions: [basicConstraints(true)],
            signingKey: pair.privateKey,
        }),
        'CERTIFICATE',
    );
    key = String(pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function panelCaFile(contents: string): string {
    const file = dir + '/panel-ca.crt';
    fs.writeFileSync(file, contents);
    config({ 'daemon.panel_ca': file });

    return file;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

test('a panel on a public certificate gives the plain install command', async () => {
    const workspace = await WorkspaceFactory.new().create();

    const command = (await actingAs(await ownerOf(workspace)).postJson(workspace.url() + '/machines/connect')).assertOk().json('command') as string;

    expect(command.startsWith('curl -fsSL ')).toBe(true);
    expect(command).not.toContain('panel-ca');
    (await get('/panel-ca.crt')).assertNotFound();
});

test('a panel on its own certificate pins its CA in the install command, and serves the same CA', async () => {
    panelCaFile(cert);
    const workspace = await WorkspaceFactory.new().create();

    const command = (await actingAs(await ownerOf(workspace)).postJson(workspace.url() + '/machines/connect')).assertOk().json('command') as string;
    const served = (await get('/panel-ca.crt')).assertOk().assertHeader('Content-Type', 'application/x-x509-ca-cert');
    const hash = sha256(served.getContent());
    const panel = String(configValue('daemon.panel_url')).replace(/\/+$/, '');

    expect(command.startsWith(`curl -fsSLk -o serveros-panel-ca.crt '${panel}/panel-ca.crt' && echo '${hash}  serveros-panel-ca.crt' | sha256sum -c && curl -fsSL --cacert serveros-panel-ca.crt `)).toBe(true);
    expect(command).toContain(`--panel-ca-sha256=${hash}`);
    expect(command.endsWith(' && rm -f serveros-panel-ca.crt')).toBe(true);
});

test('the install command waits while the panel’s CA isn’t written yet', async () => {
    config({ 'daemon.panel_ca': dir + '/not-yet.crt' });
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).postJson(workspace.url() + '/machines/connect'))
        .assertStatus(503)
        .assertJson({ error: 'The panel’s own certificate isn’t ready yet. Try again in a minute.' });
    expect(await DaemonEnrolment.query().count()).toBe(0);
});

test('only the certificates in the CA file are served, never a key next to them', async () => {
    panelCaFile(key + cert);

    const body = (await get('/panel-ca.crt')).assertOk().getContent();

    expect(body).toBe(cert);
    expect(body).not.toContain('PRIVATE KEY');

    panelCaFile(key);
    (await get('/panel-ca.crt')).assertNotFound();
});

test('the MCP tool tells provisioning scripts the pinned command too', async () => {
    panelCaFile(cert);

    const description = new AddMachine().description();
    expect(description).toContain('--panel-ca-sha256=' + sha256(cert));
    expect(description).toContain('--cacert serveros-panel-ca.crt');
});
