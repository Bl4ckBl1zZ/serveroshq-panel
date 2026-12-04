/**
 * The installer's server check (src/server/support/Install/ServerChecks.ts) on an install laid
 * out like the self-hosted image: the app folder belongs to root, and only storage/ is the
 * panel's. Not a Pest port: PHP also asked for bootstrap/cache, which the Node panel doesn't
 * have, and asking for it failed the check on every Docker install.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { EnvFile } from '@/server/support/Install/EnvFile';
import { ServerChecks } from '@/server/support/Install/ServerChecks';

const previousBase = process.env.APP_BASE_PATH;
let made: string | null = null;

afterEach(() => {
    if (previousBase === undefined) delete process.env.APP_BASE_PATH;
    else process.env.APP_BASE_PATH = previousBase;
    if (made) {
        fs.chmodSync(made, 0o755);
        fs.rmSync(made, { recursive: true, force: true });
        made = null;
    }
});

/** An app folder with only storage/ writable, like /app in the image. */
function imageLikeApp(): string {
    made = fs.mkdtempSync(path.join(os.tmpdir(), 'serveros-checks-'));
    for (const folder of ServerChecks.FOLDERS) fs.mkdirSync(path.join(made, folder), { recursive: true });
    fs.chmodSync(made, 0o555);
    process.env.APP_BASE_PATH = made;

    return made;
}

test('the folders check passes when only storage can be written to, as in the image', async () => {
    const app = imageLikeApp();

    const checks = await new ServerChecks(new EnvFile(path.join(app, 'storage/app/private/settings.env'))).run();
    const folders = checks.find((check) => check.key === 'folders');

    expect(folders).toMatchObject({ status: 'ok', detail: 'storage can be written to.' });
    expect(fs.existsSync(path.join(app, 'bootstrap'))).toBe(false);
    expect(checks.some((check) => check.status === 'fail')).toBe(false);
});

test('a storage folder the panel can’t write to still fails the check, naming it', async () => {
    const app = imageLikeApp();
    fs.chmodSync(path.join(app, 'storage/logs'), 0o555);
    // Root writes anywhere, so there's nothing to see.
    const root = typeof process.getuid === 'function' && process.getuid() === 0;

    try {
        const folders = (await new ServerChecks(new EnvFile(path.join(app, 'storage/app/private/settings.env'))).run()).find((check) => check.key === 'folders');

        if (!root) {
            expect(folders).toMatchObject({ status: 'fail', detail: "The panel can't write to storage/logs." });
            expect(folders?.command).not.toContain('bootstrap');
        }
    } finally {
        fs.chmodSync(path.join(app, 'storage/logs'), 0o755);
    }
});
