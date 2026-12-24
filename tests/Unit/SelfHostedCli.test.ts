/**
 * docker/self-hosted/serveros-panel upgrade, run for real against a fake `docker` on the PATH
 * (it records each call and answers like Docker would). Not a Pest port: the shell script had no
 * tests. A community edition built on the server can't be pulled, and an install made with
 * --local keeps the script in its own folder, not /usr/local/bin.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { basePath } from '@/server/laravel/paths';

const root = typeof process.getuid === 'function' && process.getuid() === 0;
const made: string[] = [];

afterEach(() => {
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A fake docker: `docker pull` and `docker compose ... pull` fail (nothing to pull from), the rest works. */
const FAKE_DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
if [ "$1" = compose ]; then
    case " $* " in
        *" panel:update-claim "*) echo "17 2.0.0" ;;
        *" pg_restore --file=/dev/null "*) exit 1 ;;
        *" pull --ignore-pull-failures "*) ;;
        *" ps -q web "*) echo web ;;
        *" pull"*) echo "pull access denied" >&2; exit 1 ;;
        *" pg_dump "*) echo dump ;;
        *" tar czf "*) echo tar ;;
        *" cat /app/VERSION"*) echo 2.0.0 ;;
    esac
    exit 0
fi
if [ "$1" = image ] && [ "$2" = inspect ]; then
    for local in $FAKE_LOCAL_IMAGES; do [ "\${@: -1}" = "$local" ] && echo "id-of-$local" && exit 0; done
    exit 1
fi
if [ "$1" = inspect ]; then echo id-of-the-build-before; exit 0; fi
if [ "$1" = pull ]; then exit 1; fi
if [ "$1" = run ]; then
    file="\${@: -1}"
    [ "$file" != "$FAKE_UNREADABLE" ] || exit 1
    cat "$FAKE_REPO/\${file#/app/}"
    exit 0
fi
exit 0
`;

function install(image: string): { dir: string; script: string; log: string; env: NodeJS.ProcessEnv } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'serveros-cli-'));
    made.push(dir);
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'compose.yaml'), 'services: {}\n');
    fs.writeFileSync(path.join(dir, '.env'), `SERVEROS_DOMAIN=serveros.localhost\nSERVEROS_IMAGE=${image}\nREDIS_PASSWORD=x\n`);
    // An older copy of the script, as an install made with --local keeps it.
    const script = path.join(dir, 'serveros-panel');
    fs.writeFileSync(script, fs.readFileSync(basePath('docker/self-hosted/serveros-panel'), 'utf8') + '\n# old copy\n', { mode: 0o755 });
    const log = path.join(dir, 'docker.log');

    return {
        dir,
        script,
        log,
        env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            SERVEROS_DIR: dir,
            FAKE_LOG: log,
            FAKE_REPO: basePath(),
            FAKE_LOCAL_IMAGES: 'serveros/panel:dev ghcr.io/serveroshq/panel:latest',
        },
    };
}

test.skipIf(root)('upgrade runs on a community edition built on the server, and updates the script where it runs from', () => {
    const { dir, script, log, env } = install('serveros/panel:dev');

    // Run by a relative path from another folder: the script changes into the install's.
    const run = spawnSync('bash', [path.join(path.basename(dir), 'serveros-panel'), 'upgrade'], { cwd: path.dirname(dir), env, encoding: 'utf8' });

    expect(run.stderr).not.toContain('serveros-panel:');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("Couldn't pull serveros/panel:dev");
    expect(run.stdout).toContain('Upgraded to 2.0.0.');
    expect(fs.readFileSync(script, 'utf8')).toBe(fs.readFileSync(basePath('docker/self-hosted/serveros-panel'), 'utf8'));
    expect(fs.statSync(script).mode & 0o111).not.toBe(0);
    expect(fs.readFileSync(log, 'utf8')).toContain('up -d --remove-orphans');
    expect(fs.existsSync(path.join(dir, 'backups'))).toBe(true);
});

test.skipIf(root)('upgrade stops when the official image can’t be pulled, even with an older one here', () => {
    const { dir, script, log, env } = install('ghcr.io/serveroshq/panel:latest');

    const run = spawnSync('bash', [script, 'upgrade'], { cwd: dir, env, encoding: 'utf8' });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain("couldn't pull ghcr.io/serveroshq/panel:latest.");
    expect(fs.readFileSync(log, 'utf8')).not.toContain('up -d');
    expect(fs.readFileSync(script, 'utf8')).toContain('# old copy');
});

test.skipIf(root || process.platform !== 'linux')('updater pins the chosen version on an install tracking latest', () => {
    const { dir, script, log, env } = install('serveros/panel:latest');
    env.FAKE_LOCAL_IMAGES = 'serveros/panel:2.0.0';
    const run = spawnSync('bash', [script, 'updater'], { cwd: dir, env, encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    expect(fs.readFileSync(path.join(dir, '.env'), 'utf8')).toContain('SERVEROS_IMAGE=serveros/panel:2.0.0');
    expect(fs.readFileSync(log, 'utf8')).toMatch(/panel:update-finished 17\n/);
});

test.skipIf(root || process.platform !== 'linux')('unreadable image files leave the image pin and installed files alone', () => {
    const { dir, script, env } = install('registry.example:5000/panel');
    env.FAKE_LOCAL_IMAGES = 'registry.example:5000/panel:2.0.0';
    env.FAKE_UNREADABLE = '/app/docker/self-hosted/serveros-panel';
    const run = spawnSync('bash', [script, 'upgrade', '2.0.0'], { cwd: dir, env, encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("couldn't read the script from registry.example:5000/panel:2.0.0");
    expect(fs.readFileSync(path.join(dir, '.env'), 'utf8')).toContain('SERVEROS_IMAGE=registry.example:5000/panel\n');
    expect(fs.readFileSync(path.join(dir, 'compose.yaml'), 'utf8')).toBe('services: {}\n');
    expect(fs.readFileSync(script, 'utf8')).toContain('# old copy');
});

test.skipIf(root || process.platform !== 'linux')('a corrupt database backup stops before downtime or data replacement', () => {
    const { dir, script, log, env } = install('serveros/panel:latest');
    fs.writeFileSync(path.join(dir, 'database.dump'), 'bad');
    expect(spawnSync('tar', ['czf', 'storage.tar.gz', 'compose.yaml'], { cwd: dir }).status).toBe(0);
    const run = spawnSync('bash', [script, 'restore', dir], { cwd: dir, env, encoding: 'utf8' });
    expect(run.status).toBe(1);
    const calls = fs.readFileSync(log, 'utf8');
    expect(calls).toContain('pg_restore --file=/dev/null');
    expect(calls).not.toMatch(/ stop |DROP DATABASE/);
});
