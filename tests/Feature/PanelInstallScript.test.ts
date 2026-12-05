/** tests/Feature/PanelInstallScriptTest.php (upstream 6d78ba3) */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { get } from '@tests/harness';

const installer = (): string => fs.readFileSync(path.resolve(import.meta.dirname, '../../docker/self-hosted/install.sh'), 'utf8');

test('the panel installer is served at a short address', async () => {
    const script = (await get('/panel.sh')).assertOk().assertHeader('Content-Type', 'text/plain; charset=UTF-8').getContent();

    expect(script).toBe(installer());
    expect(script.startsWith('#!/usr/bin/env bash\n')).toBe(true);
    expect(script).toContain('curl -fsSL https://serveros.com/panel.sh | sudo bash');
});

test('the panel installer asks for what it was not given, even when piped', async () => {
    const script = (await get('/panel.sh')).assertOk().getContent();

    expect(script).toContain('read -r -p "$2 " answer < /dev/tty');
    expect(script).toContain('ask DOMAIN');
    expect(script).toContain('ask EMAIL');
});

test('the panel installer is a different script from the one that connects a machine', async () => {
    expect((await get('/panel.sh')).assertOk().getContent()).not.toBe((await get('/install.sh')).assertOk().getContent());
});
