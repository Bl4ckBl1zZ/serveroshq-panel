/**
 * tests/Feature/PanelUpgradeScriptTest.php
 *
 * serveros-panel upgrade, run against a stand-in for docker. Its own variables
 * say which images can be pulled (FAKE_DOCKER_REGISTRY), which are on the
 * server (FAKE_DOCKER_LOCAL) and which one the web container runs. Linux only:
 * the script uses GNU sed.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { basePath } from '@/server/laravel/paths';

const linuxTest = test.skipIf(process.platform !== 'linux');

/** An image's ID is "id-of-" and its name. */
const FAKE_DOCKER = `#!/usr/bin/env bash
has() { case " $1 " in *" $2 "*) return 0 ;; *) return 1 ;; esac; }
case "$1" in
    pull)
        [ -z "$FAKE_DOCKER_RETRY_STATUS" ] || exit "$FAKE_DOCKER_RETRY_STATUS"
        has "$FAKE_DOCKER_REGISTRY" "\${@: -1}" ;;
    image) has "$FAKE_DOCKER_LOCAL" "\${@: -1}" && echo "id-of-\${@: -1}" ;;
    run)
        [ "\${@: -1}" != "/app/docker/self-hosted/$FAKE_DOCKER_UNREADABLE" ] || exit 1
        echo extracted ;;
    inspect) echo "id-of-$FAKE_DOCKER_RUNNING" ;;
    compose)
        shift 3
        case "$*" in
            'exec -T web sh -c '*' artisan panel:update-claim') echo '17 2026.12.15.1' ;;
            'exec -T web sh -c '*' artisan panel:update-finished 17') echo finished ;;
            'exec -T web sh -c '*' artisan panel:update-finished 17 --failed='*) echo "$*" ;;
            'exec -T web cat /app/VERSION') echo "\${FAKE_DOCKER_VERSION:-2026.12.15.1}" ;;
            'exec -T db '*) echo "$*" ;;
            'ps -q web') echo web ;;
            pull)
                [ -z "$FAKE_DOCKER_PULL_STATUS" ] || exit "$FAKE_DOCKER_PULL_STATUS"
                has "$FAKE_DOCKER_REGISTRY" "\${SERVEROS_IMAGE:-$(sed -n 's/^SERVEROS_IMAGE=//p' .env)}" ;;
        esac ;;
esac
`;

let install: string;
let script: string;

const file = (name: string): string => path.join(install, name);
const read = (name: string): string => fs.readFileSync(file(name), 'utf8');

beforeEach(() => {
    install = fs.mkdtempSync(path.join(os.tmpdir(), 'serveros-upgrade-'));
    fs.mkdirSync(file('bin'));
    fs.writeFileSync(file('compose.yaml'), 'name: serveros\n');
    fs.writeFileSync(file('.env'), 'SERVEROS_IMAGE=serveros/panel:3.11.0\nDB_PASSWORD=fake-password\n');

    // Its own copy of the script (an upgrade replaces the one it runs from), kept away from /etc/cron.d.
    script = file('serveros-panel');
    fs.writeFileSync(
        script,
        fs
            .readFileSync(basePath('docker/self-hosted/serveros-panel'), 'utf8')
            .replaceAll('/etc/cron.d/serveros-panel', file('cron')),
        { mode: 0o755 },
    );
    fs.writeFileSync(file('bin/docker'), FAKE_DOCKER, { mode: 0o755 });
});

afterEach(() => fs.rmSync(install, { recursive: true, force: true }));

function panelScript(args: string[], fake: Record<string, string> = {}) {
    const env: NodeJS.ProcessEnv = {
        ...process.env,
        PATH: `${file('bin')}:${process.env.PATH}`,
        SERVEROS_DIR: install,
        ...Object.fromEntries(Object.entries(fake).map(([name, value]) => [`FAKE_DOCKER_${name}`, value])),
    };
    delete env.SERVEROS_IMAGE;

    return spawnSync('bash', [script, ...args], { env, encoding: 'utf8' });
}

const upgradeTo = (version: string, fake: Record<string, string> = {}) => panelScript(['upgrade', version], { RUNNING: 'serveros/panel:3.11.0', ...fake });

linuxTest('an upgrade pulls the new image and names it in .env', () => {
    const result = upgradeTo('3.12.0', { REGISTRY: 'serveros/panel:3.12.0' });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).not.toContain('already here');
    expect(read('.env')).toContain('SERVEROS_IMAGE=serveros/panel:3.12.0');
});

linuxTest('an upgrade keeps the registry port on an untagged image', () => {
    fs.writeFileSync(file('.env'), 'SERVEROS_IMAGE=registry.example:5000/team/panel\n');
    const result = upgradeTo('2026.12.15.1', { REGISTRY: 'registry.example:5000/team/panel:2026.12.15.1' });

    expect(result.status, result.stderr).toBe(0);
    expect(read('.env')).toBe('SERVEROS_IMAGE=registry.example:5000/team/panel:2026.12.15.1\n');
});

linuxTest('an upgrade to an image built on the server uses the one already here', () => {
    const result = upgradeTo('3.12.0', { LOCAL: 'serveros/panel:3.12.0' });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Couldn't pull serveros/panel:3.12.0: using the one already here.");
    expect(read('.env')).toContain('SERVEROS_IMAGE=serveros/panel:3.12.0');
});

linuxTest('an upgrade to an image that is nowhere stops and leaves .env as it was', () => {
    const env = read('.env');
    const result = upgradeTo('3.12.0', { LOCAL: 'serveros/panel:3.11.0' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("there's no image by that name here");
    expect(read('.env')).toBe(env);
});

linuxTest('an upgrade stops when it can’t pull and the copy here is the one running', () => {
    fs.writeFileSync(file('.env'), 'SERVEROS_IMAGE=serveros/panel:latest\n');
    const result = upgradeTo('', { LOCAL: 'serveros/panel:latest', RUNNING: 'serveros/panel:latest' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('the one here is already running');
    expect(result.stdout).not.toContain('Upgraded');
});

// Not in the PHP: the official image can always be pulled, so an older copy of it never stands in.
linuxTest('an upgrade stops when the official image can’t be pulled, whatever is here', () => {
    fs.writeFileSync(file('.env'), 'SERVEROS_IMAGE=ghcr.io/serveroshq/panel:3.11.0\n');
    const result = upgradeTo('3.12.0', { LOCAL: 'ghcr.io/serveroshq/panel:3.12.0' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("couldn't pull ghcr.io/serveroshq/panel:3.12.0. Nothing changed: .env still names ghcr.io/serveroshq/panel:3.11.0.");
    expect(read('.env')).toBe('SERVEROS_IMAGE=ghcr.io/serveroshq/panel:3.11.0\n');
});

linuxTest('an image rebuilt under the running tag is used', () => {
    fs.writeFileSync(file('.env'), 'SERVEROS_IMAGE=serveros/panel:latest\n');
    const result = upgradeTo('', { LOCAL: 'serveros/panel:latest', RUNNING: 'the-build-before' });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('using the one already here.');
});

linuxTest('an upgrade stops when an image other than the panel’s can’t be pulled', () => {
    const env = read('.env');
    const result = upgradeTo('3.12.0', { REGISTRY: 'serveros/panel:3.12.0', PULL_STATUS: '1' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("couldn't pull every image");
    expect(read('.env')).toBe(env);
});

linuxTest.each([
    ['the first pull', '130', ''],
    ['the second look at the panel’s image', '1', '130'],
])('a pull stopped with Ctrl-C stops the upgrade: %s', (_when, pullStatus, retryStatus) => {
    const env = read('.env');
    const result = upgradeTo('3.12.0', { LOCAL: 'serveros/panel:3.12.0', PULL_STATUS: pullStatus, RETRY_STATUS: retryStatus });

    expect(result.status).toBe(130);
    expect(result.stdout).not.toContain('already here');
    expect(read('.env')).toBe(env);
});

linuxTest('a quoted image in .env is read without the quotes', () => {
    fs.writeFileSync(file('.env'), 'SERVEROS_IMAGE="serveros/panel:3.11.0"\n');
    const result = upgradeTo('3.12.0', { REGISTRY: 'serveros/panel:3.12.0' });

    expect(result.status, result.stderr).toBe(0);
    expect(read('.env')).toBe('SERVEROS_IMAGE=serveros/panel:3.12.0\n');
});

linuxTest('the updater pins the claimed version even when the install tracks latest', () => {
    fs.writeFileSync(file('.env'), 'SERVEROS_IMAGE=serveros/panel:latest\n');
    const result = panelScript(['updater'], { REGISTRY: 'serveros/panel:2026.12.15.1' });

    expect(result.status, result.stderr).toBe(0);
    for (const line of ['Backing up first', 'Pulling serveros/panel:2026.12.15.1', 'finished']) expect(result.stdout).toContain(line);
    expect(read('.env')).toContain('SERVEROS_IMAGE=serveros/panel:2026.12.15.1');
});

linuxTest.each(['compose.yaml', 'serveros-panel'])('an unreadable release file leaves the installed files and image pin alone: %s', (unreadable) => {
    const env = read('.env');
    const before = read('serveros-panel');
    const result = upgradeTo('3.12.0', { REGISTRY: 'serveros/panel:3.12.0', UNREADABLE: unreadable });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('from serveros/panel:3.12.0');
    expect(result.stderr).toContain('.env still names serveros/panel:3.11.0');
    expect(read('.env')).toBe(env);
    expect(read('compose.yaml')).toBe('name: serveros\n');
    expect(read('serveros-panel')).toBe(before);
});

linuxTest('the updater reports a failed rollback when the newer version is still running', () => {
    fs.writeFileSync(file('.env'), 'SERVEROS_IMAGE=serveros/panel:2026.12.16\n');
    const result = panelScript(['updater'], { REGISTRY: 'serveros/panel:2026.12.15.1', VERSION: '2026.12.16' });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('panel:update-finished 17 --failed=The panel is running 2026.12.16. Expected 2026.12.15.1.');
});

linuxTest('a restore recreates the database before loading it', () => {
    fs.writeFileSync(file('database.dump'), 'dump');
    expect(spawnSync('tar', ['czf', 'storage.tar.gz', 'compose.yaml'], { cwd: install }).status).toBe(0);
    const result = panelScript(['restore', install]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('DROP DATABASE IF EXISTS serveros -c CREATE DATABASE serveros\nexec -T db pg_restore -U serveros -d serveros --no-owner');
});
