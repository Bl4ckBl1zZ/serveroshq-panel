/** tests/Unit/SelfHostedSetupTest.php */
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
