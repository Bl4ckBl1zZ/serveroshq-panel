/** tests/Unit/SelfHostedSetupTest.php */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import yaml from 'js-yaml';
import { expect, test } from 'vitest';
import { basePath } from '@/server/laravel/paths';

function selfHostedFile(p: string): string {
    return fs.readFileSync(basePath(p), 'utf8');
}

type Compose = { services: Record<string, { volumes?: string[]; command?: string[] }>; 'x-panel': { environment: Record<string, unknown> } };

test('the gateway can’t read Caddy’s data, where its private keys are', () => {
    const compose = yaml.load(selfHostedFile('docker/self-hosted/compose.yaml')) as Compose;

    expect((compose.services.gateway!.volumes ?? []).filter((volume) => volume.startsWith('caddy-data:'))).toHaveLength(0);
    expect(selfHostedFile('docs/self-hosting.md')).not.toContain('GATEWAY_PANEL_CA=/data/');
});

test('Redis asks for the password the install sets, and the panel sends it', () => {
    const compose = yaml.load(selfHostedFile('docker/self-hosted/compose.yaml')) as Compose;

    expect((compose.services.redis!.command ?? []).join(' ')).toContain('--requirepass');
    expect(compose['x-panel'].environment).toHaveProperty('REDIS_PASSWORD');
    expect(selfHostedFile('docker/self-hosted/install.sh')).toContain('REDIS_PASSWORD=%s');
    expect(selfHostedFile('docker/self-hosted/serveros-panel')).toContain('set_env REDIS_PASSWORD');
});

test('the gateway is built from the daemon commit the panel is tested with', () => {
    const dockerfile = selfHostedFile('docker/self-hosted/Dockerfile');

    expect(dockerfile).toMatch(/ARG DAEMON_COMMIT=[0-9a-f]{40}\n/);
    expect(dockerfile).toContain('rev-parse HEAD)" = "${DAEMON_COMMIT}"');
});

test('the plain-server steps keep the code out of the web server user’s hands', () => {
    const docs = selfHostedFile('docs/self-hosting.md');

    expect(docs).not.toContain("build it, as the web server's user");
    expect(docs).not.toContain("then as the web server's user in the panel's folder");
    // The PHP steps were: chown only storage, bootstrap/cache and .env;
    // composer install as the owner; package:discover as www-data. The
    // Node steps keep the same split.
    expect(docs).toContain('chown -R www-data:www-data storage .env');
    expect(docs).toContain("as root or a deploy user, not the web server's user");
    expect(docs).toContain('npm ci && npm run build');
    expect(docs).toContain('sudo -u www-data node --import tsx src/server/console/cli.ts');
    expect(docs).not.toContain('sudo -u www-data npm');
    expect(docs).not.toContain('chown -R www-data:www-data .\n');
    expect(fs.readFileSync(basePath('.npmrc'), 'utf8')).toContain('ignore-scripts=true');
});

test('a self-hosted panel needs one DNS record, and nothing asks for a wildcard', () => {
    const script = selfHostedFile('docker/self-hosted/install.sh');

    expect(script).not.toContain('*.$DOMAIN');
    expect(script).not.toContain('*.panel.example.com');
    expect(script).not.toContain('serveros-check-');
    expect(selfHostedFile('README.md')).not.toContain('*.panel.example.com');
    expect(selfHostedFile('docs/self-hosting.md')).toContain("there's no wildcard record to add");
});

test('without a domain the installer uses a name made from the server’s address', () => {
    const script = selfHostedFile('docker/self-hosted/install.sh');
    const functions = script.match(/^(?:is_ipv4|ip_domain)\(\) .*$/gm) ?? [];
    expect(functions).toHaveLength(2);

    const run = (call: string): string => {
        try {
            return execFileSync('bash', ['-c', functions.join('\n') + '\n' + call], { encoding: 'utf8' }).trim();
        } catch (e) {
            return String((e as { stdout?: string }).stdout ?? '').trim();
        }
    };

    expect(run('ip_domain 203.0.113.10')).toBe('203-0-113-10.sslip.io');
    expect(run('ip_domain 2a01:4f8:c17:b8f::2')).toBe('2a01-4f8-c17-b8f--2.sslip.io');
    expect(run('is_ipv4 203.0.113.10 && echo yes')).toBe('yes');
    expect(run('is_ipv4 panel.example.com || echo no')).toBe('no');
    expect(script).toContain('[ "$IP_DOMAIN" = 1 ] && [ -z "$EMAIL" ]');
    expect(script).toContain('serveros-panel domain panel.example.com');
});

test('the docs only run commands in containers the compose file defines', () => {
    const compose = yaml.load(selfHostedFile('docker/self-hosted/compose.yaml')) as Compose;
    const named = [...selfHostedFile('docs/self-hosting.md').matchAll(/docker compose exec ([a-z0-9-]+)/g)].map((m) => m[1]);

    expect(named).not.toHaveLength(0);
    expect([...new Set(named.filter((service) => !(service in compose.services)))]).toEqual([]);
});

test('the panel command moves an install to another domain', () => {
    const panel = selfHostedFile('docker/self-hosted/serveros-panel');

    expect(panel).toContain('domain) domain "$@" ;;');
    expect(panel).toContain('set_env SERVEROS_DOMAIN "$name"');
    expect(panel).toContain('serveros-panel domain <name> [email]');
    expect(selfHostedFile('docs/self-hosting.md')).toContain('serveros-panel domain panel.example.com you@example.com');
});
