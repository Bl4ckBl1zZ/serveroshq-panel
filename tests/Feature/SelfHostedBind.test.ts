/** tests/Feature/SelfHostedBindTest.php */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { afterEach, expect, test } from 'vitest';
import { basePath } from '@/server/laravel/paths';
import { installerFunctions } from '../Support/installer';

const made: string[] = [];

afterEach(() => {
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const file = (p: string): string => fs.readFileSync(basePath(p), 'utf8');

function tempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'serveros-bind-'));
    made.push(dir);
    return dir;
}

/** What an install's .env holds, in order, without the domain. */
function settings(dir: string): [string, string][] {
    return fs.readFileSync(path.join(dir, '.env'), 'utf8').split('\n').filter(Boolean)
        .map((line): [string, string] => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
        .filter(([key]) => key !== 'SERVEROS_DOMAIN');
}

const bash = (script: string, env: Record<string, string> = {}): string => {
    const result = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, ...env } });
    return (result.stdout + result.stderr).trim();
};

/** Runs the installer's --bind settings on an .env, the way the script does, and returns what it holds after. */
function bindSettings(env: string, bind: string, { tunnel = false, ports = {} }: { tunnel?: boolean; ports?: Record<string, string> } = {}): [string, string][] {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, '.env'), env);
    bash(
        [
            installerFunctions('ipv6_canonical', 'is_ipv6', 'port_number', 'set_env', 'bind_settings'),
            'cd "$INSTALL_DIR"',
            '! is_ipv6 "$BIND" || BIND="$(ipv6_canonical "$BIND")"',
            'bind_settings',
        ].join('\n'),
        { INSTALL_DIR: dir, BIND: bind, TUNNEL: tunnel ? '1' : '0', ...ports },
    );
    return settings(dir);
}

test('--bind keeps a new install’s panel and gateway to one address, and running it again moves them', () => {
    const fresh = bindSettings('SERVEROS_DOMAIN=panel.example.com\n', '203.0.113.10');
    expect(fresh).toEqual([
        ['SERVEROS_BIND', '203.0.113.10'],
        ['HTTP_PORT', '203.0.113.10:80'],
        ['HTTPS_PORT', '203.0.113.10:443'],
        ['GATEWAY_PUBLISH', '203.0.113.10:8443'],
    ]);

    const env = `SERVEROS_DOMAIN=panel.example.com\n${fresh.map((line) => line.join('=')).join('\n')}\n`;
    expect(bindSettings(env, '203.0.113.11')).toEqual([
        ['SERVEROS_BIND', '203.0.113.11'],
        ['HTTP_PORT', '203.0.113.11:80'],
        ['HTTPS_PORT', '203.0.113.11:443'],
        ['GATEWAY_PUBLISH', '203.0.113.11:8443'],
    ]);
});

test('--bind writes an IPv6 address the way the server prints it, in brackets where a port follows', () => {
    expect(bindSettings('SERVEROS_DOMAIN=panel.example.com\n', '2001:0DB8:0:0::10')).toEqual([
        ['SERVEROS_BIND', '2001:db8::10'],
        ['HTTP_PORT', '[2001:db8::10]:80'],
        ['HTTPS_PORT', '[2001:db8::10]:443'],
        ['GATEWAY_PUBLISH', '[2001:db8::10]:8443'],
    ]);
});

test('behind a tunnel --bind moves only the gateway, and a custom gateway port stays what machines are told', () => {
    expect(bindSettings('HTTP_PORT=127.0.0.1:18080\nHTTPS_PORT=127.0.0.1:18443\n', '203.0.113.10', { tunnel: true })).toEqual([
        ['HTTP_PORT', '127.0.0.1:18080'],
        ['HTTPS_PORT', '127.0.0.1:18443'],
        ['SERVEROS_BIND', '203.0.113.10'],
        ['GATEWAY_PUBLISH', '203.0.113.10:8443'],
    ]);
    expect(bindSettings('SERVEROS_DOMAIN=panel.example.com\n', '203.0.113.10', { ports: { GATEWAY_PORT: '9443' } })).toEqual([
        ['SERVEROS_BIND', '203.0.113.10'],
        ['HTTP_PORT', '203.0.113.10:80'],
        ['HTTPS_PORT', '203.0.113.10:443'],
        ['GATEWAY_PORT', '9443'],
        ['GATEWAY_PUBLISH', '203.0.113.10:9443'],
    ]);
});

test('a port taken on another address doesn’t stop --bind, whichever way an IPv6 address is written', () => {
    const run = (call: string): string => bash(`${installerFunctions('ipv6_canonical', 'only_on')}\n${call}`);
    const listening = 'LISTEN 0 511 198.51.100.7:80 0.0.0.0:* users:(("nginx",pid=10,fd=6))\\nLISTEN 0 511 [2001:db8::10]:443 [::]:* users:(("caddy",pid=13,fd=7))';
    const owners = (address: string): string => run(`printf '${listening}\\n' | only_on 4 "$(ipv6_canonical '${address}')" | sed -n 's/.*(("\\([a-z]*\\)".*/\\1/p' | tr '\\n' ' '`);

    expect(owners('2001:0db8::10')).toBe('caddy');
    expect(owners('2001:DB8:0:0:0:0:0:10')).toBe('caddy');
    expect(owners('2001:db8::11')).toBe('');
    expect(run('ipv6_canonical 0:0:0:0:0:0:0:0')).toBe('::');
    expect(run('ipv6_canonical fe80:0:0:0:1:0:0:1')).toBe('fe80::1:0:0:1');
});

test('--bind refuses an image from before it, and a bound gateway is checked where it listens', () => {
    const script = file('docker/self-hosted/install.sh');
    const check = script.indexOf('grep -q GATEWAY_PUBLISH');
    const compose = yaml.load(file('docker/self-hosted/compose.yaml')) as {
        services: { gateway: { ports: string[] } };
        'x-panel': { environment: Record<string, unknown> };
    };

    expect(check).toBeGreaterThan(-1);
    expect(script.indexOf('    bind_settings\n')).toBeGreaterThan(check);
    expect(script.indexOf(`printf '%s\\n' "$image_compose" > compose.yaml`)).toBeGreaterThan(check);
    expect(compose.services.gateway.ports).toEqual(['${GATEWAY_PUBLISH:-${GATEWAY_PORT:-8443}}:8443']);
    expect(compose['x-panel'].environment.DAEMON_GATEWAY_PROBE_HOST).toBe('${DAEMON_GATEWAY_PROBE_HOST-${SERVEROS_BIND:-host.docker.internal}}');
});

// serveros-panel runs on Linux (GNU sed).
test.runIf(process.platform === 'linux')('serveros-panel bind moves an install that’s running to one address and back, and puts the old settings back when it can’t start there', () => {
    const dir = tempDir();
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.copyFileSync(basePath('docker/self-hosted/compose.yaml'), path.join(dir, 'compose.yaml'));
    fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/bash\nif [ "$1" = compose ] && [[ " $* " == *' up '* ]] && [ -n "\${FAIL_UP:-}" ]; then exit 1; fi\nexit 0\n`, { mode: 0o755 });
    const panel = basePath('docker/self-hosted/serveros-panel');
    const run = (address: string, env: Record<string, string> = {}): string => {
        const result = spawnSync('bash', [panel, 'bind', address], { encoding: 'utf8', env: { ...process.env, SERVEROS_DIR: dir, PATH: `${bin}:${process.env.PATH}`, ...env } });
        return result.stdout + result.stderr;
    };

    fs.writeFileSync(path.join(dir, '.env'), 'SERVEROS_DOMAIN=panel.example.com\nHTTP_PORT=8080\n');
    run('127.0.0.1');
    expect(settings(dir)).toEqual([['HTTP_PORT', '127.0.0.1:8080'], ['SERVEROS_BIND', '127.0.0.1'], ['HTTPS_PORT', '127.0.0.1:443'], ['GATEWAY_PUBLISH', '127.0.0.1:8443']]);

    run('all');
    expect(settings(dir)).toEqual([['HTTP_PORT', '8080']]);

    expect(run('127.0.0.1', { FAIL_UP: '1' })).toContain("so it's back on its old settings");
    expect(settings(dir)).toEqual([['HTTP_PORT', '8080']]);
    expect(fs.existsSync(path.join(dir, '.env.before-bind'))).toBe(false);
    expect(run('0.0.0.0')).toContain('serveros-panel bind all');
    expect(run('panel.example.com')).toContain("isn't an IP address");

    fs.writeFileSync(path.join(dir, '.env'), 'SERVEROS_TUNNEL=cloudflare\nHTTP_PORT=127.0.0.1:18080\nHTTPS_PORT=127.0.0.1:18443\n');
    run('127.0.0.1');
    expect(settings(dir)).toEqual([
        ['SERVEROS_TUNNEL', 'cloudflare'],
        ['HTTP_PORT', '127.0.0.1:18080'],
        ['HTTPS_PORT', '127.0.0.1:18443'],
        ['SERVEROS_BIND', '127.0.0.1'],
        ['GATEWAY_PUBLISH', '127.0.0.1:8443'],
    ]);
    const docs = file('docs/self-hosting.md');
    expect(docs).toContain('sudo serveros-panel upgrade latest\nsudo serveros-panel bind 203.0.113.10');
    expect(docs).toContain('sudo serveros-panel bind all');
});
