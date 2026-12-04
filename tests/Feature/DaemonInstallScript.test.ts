/** tests/Feature/DaemonInstallScriptTest.php */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { config, get } from '@tests/harness';

test('the installer points at this panel and its release feed', async () => {
    config({
        'daemon.install_url': 'https://panel.example.com/install.sh',
        'daemon.panel_url': 'https://panel.example.com/',
        'daemon.releases_url': 'https://releases.example.com',
    });

    const script = (await get('/install.sh')).assertOk().assertHeader('Content-Type', 'text/plain; charset=UTF-8').getContent();

    expect(script.startsWith('#!/usr/bin/env bash\n')).toBe(true);
    expect(script).toContain('curl -fsSL https://panel.example.com/install.sh | sudo bash -s -- --token=ENROL_TOKEN');
    expect(script).toContain('PANEL="${SERVEROS_PANEL:-https://panel.example.com}"');
    expect(script).toContain('RELEASES="${SERVEROS_RELEASES:-https://releases.example.com}"');
    expect(script).not.toContain('__SERVEROS_');
    expect(script).not.toContain('serveros.com');
});

test('an address that could break out of the script is left out, so it asks for --panel', async () => {
    config({ 'daemon.panel_url': 'https://x.example.com/"; rm -rf / #' });

    const script = (await get('/install.sh')).assertOk().getContent();
    expect(script).toContain('PANEL="${SERVEROS_PANEL:-}"');
    expect(script).toContain('[ -n "$PANEL" ] || fail "no panel address.');
});

test('a package can serve its own installer', async () => {
    const own = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'install')), 'install');
    fs.writeFileSync(own, '#!/bin/sh\necho ours\n');
    config({ 'daemon.install_script': own });

    expect((await get('/install.sh')).assertOk().getContent()).toBe('#!/bin/sh\necho ours\n');
});

test('the installer checks the release signature with this panel’s key before installing', async () => {
    config({ 'daemon.release_pubkey': 'AB'.repeat(32) });

    const script = (await get('/install.sh')).assertOk().getContent();

    expect(script).toContain(`RELEASE_KEY="${'ab'.repeat(32)}"`);
    expect(script.indexOf('openssl pkeyutl -verify')).toBeLessThan(script.indexOf('install -m 0755'));
});

test('a release key that isn’t one is left out of the installer', async () => {
    config({ 'daemon.release_pubkey': 'ab"; rm -rf / #' });

    expect((await get('/install.sh')).assertOk().getContent()).toContain('RELEASE_KEY=""');
});
