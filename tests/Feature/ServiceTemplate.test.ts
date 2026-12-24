/** tests/Feature/ServiceTemplateTest.php */
import crypto, { createHash, createHmac } from 'node:crypto';
import fs from 'node:fs';
import yaml from 'js-yaml';
import { expect, test } from 'vitest';
import { Http, RequestException, Response as ClientResponse, type Request as ClientRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { resourcePath } from '@/server/laravel/paths';
import { ToolError } from '@/server/mcp/ToolError';
import { ListTemplates } from '@/server/mcp/tools/Deploy/ListTemplates';
import { RefResolver } from '@/server/mcp/tools/Deploy/RefResolver';
import { AppInstall } from '@/server/models/AppInstall';
import { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { RepositoryDetector } from '@/server/support/ServiceTemplates/RepositoryDetector';
import { ServiceTemplate } from '@/server/support/ServiceTemplates/ServiceTemplate';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import templateData from '@/server/support/ServiceTemplates/templates.json';
import { TemplateDeployment } from '@/server/support/ServiceTemplates/TemplateDeployment';
import { phpJsonEncode } from '@/server/support/Deploys/php';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config } from '@tests/harness';
import { commandRequests, fakeGateway, ownerOf } from './AppsDeploy.helpers';

async function templateMachine(): Promise<[Workspace, Machine, string]> {
    fakeGateway();

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ ip_address: '203.0.113.7' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}/deploy`];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sentJob(): Record<string, any> {
    const command = commandRequests()[0];
    expect(command).toBeDefined();

    return JSON.parse(command.body()).command.job;
}

test('the catalog has four hundred and seventy-three valid templates and every compose variable is provided', () => {
    const templates = ServiceTemplateCatalog.make().all();

    expect(templates.size).toBe(473);

    for (const template of templates.values()) {
        expect((ServiceTemplate.CATEGORIES as readonly string[]).includes(template.category)).toBe(true);

        // Railpack works the build out, and an image has nothing to build.
        if (template.railpack() || template.isImage()) {
            expect(template.dockerfile).toBeNull();
            expect(template.files).toEqual({});
            continue;
        }

        if (template.composeFromRepo()) {
            expect(template.isApp()).toBe(true);
            expect(template.dockerfile).toBeNull();
            continue;
        }
        if (template.isApp()) {
            expect(template.dockerfile).not.toBeNull();
            if (template.dockerfile !== 'Dockerfile') expect(template.files).toHaveProperty([template.dockerfile!]);
            continue;
        }

        const compose = template.files['compose.yaml'];
        const used = [...compose.matchAll(/\$\{([A-Z0-9_]+)(?::?-[^}]*)?\}/g)].map((m) => m[1]);
        // Compose fills the project name in, so a template can key its names off it.
        const provided = [...template.env.map((field) => field.key), 'PORT', 'DOCKER_BRIDGE', 'COMPOSE_PROJECT_NAME'];

        expect(compose, `${template.slug} hardcodes Docker's bridge`).not.toContain('172.17.0.1');
        expect(
            [...new Set(used)].filter((name) => !provided.includes(name)),
            `${template.slug} uses variables it never sets`,
        ).toEqual([]);
    }
});

test('a database template deploys its compose file with a generated password', async () => {
    const [workspace, , url] = await templateMachine();

    const response = (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'postgres', service: 'main-db', port: 5433 })).assertAccepted();

    const job = sentJob();

    expect(job.repo).toBe('');
    expect(job.compose_file).toBe('compose.yaml');
    expect(job.files).toHaveProperty(['compose.yaml']);
    expect(job.commit).toMatch(/^[a-f0-9]{40}$/);
    expect(job.port).toBe(5433);
    expect(job.env.PORT).toBe('5433');
    expect(job.env.POSTGRES_USER).toBe('app');
    expect(job.env.POSTGRES_PASSWORD.length).toBe(24);
    expect(job.health).toBeNull();
    expect(job.domains).toEqual([]);

    expect(response.json('generated.0.key')).toBe('POSTGRES_PASSWORD');
    expect(response.json('generated.0.value')).toBe(job.env.POSTGRES_PASSWORD);
});

test('a database template runs another tag of its image when one is asked for, and is the same deploy as before without one', async () => {
    const template = ServiceTemplateCatalog.make().find('postgres')!;
    const machine = await MachineFactory.new().create();
    const plain = await TemplateDeployment.make(template, machine, { service: 'db' });
    const tagged = await TemplateDeployment.make(template, machine, { service: 'db', tag: '16-alpine' });
    const sent = (deployment: TemplateDeployment) => JSON.parse(JSON.stringify(deployment.job())) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const composeOf = async (tag: string) => sent(await TemplateDeployment.make(template, machine, { service: 'db', tag })).files['compose.yaml'] as string;

    expect(plain.commit()).toBe(createHash('sha1').update(`postgres\n${phpJsonEncode(template.files)}`).digest('hex'));
    expect(sent(plain).files['compose.yaml']).toBe(template.files['compose.yaml']);
    expect(tagged.commit()).not.toBe(plain.commit());
    expect(sent(tagged).files['compose.yaml']).toContain('image: postgres:16-alpine\n');
    expect(sent(tagged).files['compose.yaml']).toContain('- data:/var/lib/postgresql/data\n');
    // What a deploy ran on is read back from it, so a copy of it runs the same.
    expect(TemplateDeployment.tagOf(template, sent(tagged))).toBe('16-alpine');
    expect(TemplateDeployment.tagOf(template, sent(plain))).toBeNull();
    // PostgreSQL 18 keeps its data a folder up.
    const eighteen = await composeOf('18');
    expect(eighteen).toContain('image: postgres:18\n');
    expect(eighteen).toContain('- data:/var/lib/postgresql\n');
    expect(eighteen).not.toContain('/var/lib/postgresql/data');
    // Not a tag Docker takes.
    expect(await composeOf('16 && rm')).toBe(template.files['compose.yaml']);
});

test('OrangePost offers Cloudflare setup and deploys a persistent local SMTP installation', async () => {
    const [workspace, , url] = await templateMachine();
    const template = ServiceTemplateCatalog.make().find('orangepost')!;
    const props = template.toPageProps();

    expect(props.cloudflareUrl).toBe('https://deploy.workers.cloudflare.com/?url=https://github.com/0xpratzyy/orangepost/tree/60ce0d9d5a2f8b56d92c9594efed2cffd8364480');
    for (const text of ['OrangePost', 'D1']) expect(props.cloudflareNotes).toContain(text);
    const warnings = (props.setupWarnings as string[]).join(' ');
    for (const text of ['No published image', '1 to 2 GB', 'public HTTPS domain', 'email links will not work']) expect(warnings).toContain(text);
    expect(ServiceTemplateCatalog.make().search('orangepost')[0].slug).toBe('orangepost');

    const response = (
        await actingAs(await ownerOf(workspace)).postJson(url, {
            template: 'orangepost',
            service: 'email',
            domain: 'email.example.com',
            port: 8788,
            env: { SMTP_HOST: 'smtp.example.com', SMTP_USER: 'mailer', SMTP_PASSWORD: 'smtp-secret' },
        })
    ).assertAccepted();

    const job = sentJob();

    expect(job.env.ADMIN_TOKEN).toHaveLength(64);
    expect(job.env.PUBLIC_URL).toBe('https://email.example.com');
    expect(job.env.SMTP_HOST).toBe('smtp.example.com');
    expect(job.env.SMTP_PASSWORD).toBe('smtp-secret');
    expect(job.env.SMTP_REQUIRE_TLS).toBe('true');
    expect(job.env.PORT).toBe('8788');
    expect(job.health.path).toBe('/health');
    for (const text of ['build: .', 'data:/data', '127.0.0.1:${PORT}:8787']) expect(job.files['compose.yaml']).toContain(text);
    for (const text of ['60ce0d9d5a2f8b56d92c9594efed2cffd8364480', 'USER node']) expect(job.files.Dockerfile).toContain(text);
    // What its Dockerfile copies and runs, as the files in resources/service-templates/orangepost.
    for (const file of ['server.mjs', 'database.mjs', 'queue.mjs', 'smtp.mjs', 'package.json', 'package-lock.json']) {
        expect(job.files[`runtime/${file}`]).toBe(fs.readFileSync(resourcePath(`service-templates/orangepost/${file}`), 'utf8'));
    }
    expect(response.json('generated.0.value')).toBe(job.env.ADMIN_TOKEN);
});

test('OrangePost requires an SMTP host before queuing a local installation', async () => {
    const [workspace, , url] = await templateMachine();

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'orangepost', service: 'email' })).assertUnprocessable().assertJsonValidationErrors(['env.SMTP_HOST']);

    Http.assertNothingSent();
});

test('Stalwart 1 keeps its config and publishes the domain as its public URL', async () => {
    const [workspace, machine, url] = await templateMachine();
    await machine.forceFill({ daemon_version: '0.1.1-pre.52' }).save();

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'stalwart', service: 'mail', domain: 'mail.acme.io', port: 8080, https: false })).assertAccepted();

    const job = sentJob();
    const compose: string = job.files['compose.yaml'];

    expect(job.env.STALWART_PUBLIC_URL).toBe('https://mail.acme.io');
    expect(compose).toContain('image: stalwartlabs/stalwart:v1');
    expect(compose).toContain('init: true');
    expect(compose).toContain('STALWART_PUBLIC_URL: ${STALWART_PUBLIC_URL}');
    expect(compose).toContain('stalwart-etc:/etc/stalwart');
    expect(compose).toContain('stalwart-data:/var/lib/stalwart');
    expect(compose).toContain('127.0.0.1:${PORT}:8080');
    expect(compose).not.toContain('/opt/stalwart');
    expect(compose).not.toContain('"443:443"');
});

test('Stalwart without a domain does not pass an empty public URL', async () => {
    const [workspace, , url] = await templateMachine();

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'stalwart', service: 'mail', port: 8080 })).assertAccepted();

    const job = sentJob();

    expect(job.env).not.toHaveProperty('STALWART_PUBLIC_URL');
    expect(job.files['compose.yaml']).not.toContain('STALWART_PUBLIC_URL');
    expect(job.files['compose.yaml']).toContain('stalwart-etc:/etc/stalwart');
});

test('a typed Stalwart public URL is kept', async () => {
    const [workspace, , url] = await templateMachine();

    (
        await actingAs(await ownerOf(workspace)).postJson(url, {
            template: 'stalwart',
            service: 'mail',
            domain: 'mail.acme.io',
            port: 8080,
            env: { STALWART_PUBLIC_URL: 'https://mail.acme.io:8443' },
        })
    ).assertAccepted();

    expect(sentJob().env.STALWART_PUBLIC_URL).toBe('https://mail.acme.io:8443');
});

test('ChainOS takes its https domain as its address, and the tunnel address when it has none', async () => {
    const [workspace, , url] = await templateMachine();

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'chainos', service: 'flows', domain: 'flows.acme.io' })).assertAccepted();

    const job = sentJob();
    const compose = job.files['compose.yaml'];

    expect(job.env.APP_URL).toBe('https://flows.acme.io');
    expect(job.env.PORT).toBe('5690');
    expect(job.health.path).toBe('/api/auth/ok');
    expect(compose).toContain('image: ghcr.io/ahm0xc/chainos:latest');
    expect(compose).toContain('BETTER_AUTH_URL: ${APP_URL}');
    expect(compose).toContain('export BETTER_AUTH_URL="http://127.0.0.1:${PORT}"');
    expect(compose).toContain('127.0.0.1:${PORT}:5690');
    expect(compose).toContain('data:/data');
});

test('OpenBao keeps its data in raft on the 2.7 image, since OpenBao 2.7.0 has no file storage', async () => {
    const [workspace, , url] = await templateMachine();

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'openbao', service: 'openbao', port: 8200 })).assertAccepted();

    const job = sentJob();
    const compose = job.files['compose.yaml'];
    const config = job.files['openbao.hcl'];

    expect(compose).toContain('image: openbao/openbao:2.7');
    expect(compose).not.toContain(':latest');
    // The image makes /openbao/file and lets OpenBao write to it, so the volume stays there.
    expect(compose).toContain('data:/openbao/file');
    expect(config).toContain('storage "raft"');
    expect(config).toContain('path    = "/openbao/file/raft"');
    expect(config).toContain('node_id = "openbao"');
    expect(config).toContain('cluster_addr  = "http://127.0.0.1:8201"');
    expect(config).not.toContain('storage "file"');
});

test('Next-Identity Server runs its migrations before a pinned release, on https at its domain, with secrets it generates', async () => {
    const [workspace, , url] = await templateMachine();

    const response = (
        await actingAs(await ownerOf(workspace)).postJson(url, {
            template: 'next-identity-server',
            service: 'auth',
            domain: 'auth.example.com',
            port: 3000,
            env: {
                EMAIL_FROM: 'Auth <no-reply@example.com>',
                SMTP_HOST: 'smtp.example.com',
                SMTP_USER: 'mailer',
                SMTP_PASSWORD: 'smtp-secret',
            },
        })
    ).assertAccepted();

    const job = sentJob();
    const compose = job.files['compose.yaml'];

    expect(compose).toContain('image: ghcr.io/sajanv88/auth-server:v1.10.0');
    expect(compose).not.toContain(':latest');
    expect(compose).toContain('node packages/db/dist/migrate.mjs && exec node apps/auth-server/server.js');
    expect(compose).toContain('DATABASE_URL: postgres://auth@db:5432/auth');
    expect(compose).toContain('PGPASSWORD: ${DB_PASSWORD}');
    expect(compose).toContain('EMAIL_PROVIDER: smtp');
    expect(compose).toContain('127.0.0.1:${PORT}:3000');
    expect(job.env.APP_URL).toBe('https://auth.example.com');
    expect(job.env.SMTP_PORT).toBe('587');
    expect(job.env.AUTH_SECRET).toHaveLength(48);
    expect(job.env.DB_PASSWORD).toHaveLength(24);
    expect(job.health.path).toBe('/api/ready');
    expect(job.domains).toEqual(['auth.example.com']);
    expect(Object.fromEntries((response.json('generated') as { key: string; value: string }[]).map(({ key, value }) => [key, value]))).toEqual({
        AUTH_SECRET: job.env.AUTH_SECRET,
        DB_PASSWORD: job.env.DB_PASSWORD,
    });
});

test('Next-Identity Server takes a database password with URL characters, since it stays out of the URL', async () => {
    const [workspace, , url] = await templateMachine();

    (
        await actingAs(await ownerOf(workspace)).postJson(url, {
            template: 'next-identity-server',
            service: 'auth',
            domain: 'auth.example.com',
            port: 3000,
            env: {
                EMAIL_FROM: 'Auth <no-reply@example.com>',
                SMTP_HOST: 'smtp.example.com',
                SMTP_USER: 'mailer',
                SMTP_PASSWORD: 'smtp-secret',
                DB_PASSWORD: 'p#ss/w@rd:x?y%z',
            },
        })
    ).assertAccepted();

    const job = sentJob();

    expect(job.env.DB_PASSWORD).toBe('p#ss/w@rd:x?y%z');
    expect(job.files['compose.yaml']).not.toContain(':${DB_PASSWORD}@');
});

test('Next-Identity Server needs its SMTP settings, since it only sends email over SMTP', async () => {
    const [workspace, , url] = await templateMachine();

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'next-identity-server', service: 'auth' }))
        .assertUnprocessable()
        .assertJsonValidationErrors(['env.EMAIL_FROM', 'env.SMTP_HOST', 'env.SMTP_USER', 'env.SMTP_PASSWORD']);

    Http.assertNothingSent();
});

test('Supabase gets its anon and service role keys signed with the JWT secret it generates', async () => {
    const [workspace, , url] = await templateMachine();

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'supabase', service: 'supabase' })).assertAccepted();

    const env = sentJob().env;
    const claims = (jwt: string): Record<string, unknown> => {
        const [header, payload, signature] = jwt.split('.');
        const expected = createHmac('sha256', env.JWT_SECRET).update(`${header}.${payload}`).digest('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        expect(expected).toBe(signature);

        return JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    };

    expect(env.JWT_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(claims(env.ANON_KEY)).toMatchObject({ role: 'anon', iss: 'supabase' });
    expect(claims(env.SERVICE_ROLE_KEY)).toMatchObject({ role: 'service_role' });
    expect(claims(env.ANON_KEY).exp).toBeGreaterThan(now().addYears(9).getTimestamp());
});

test('Supabase passes Google, GitHub and Discord sign-in settings to the auth service, off when left blank', async () => {
    const [workspace, , url] = await templateMachine();

    (
        await actingAs(await ownerOf(workspace)).postJson(url, {
            template: 'supabase',
            service: 'supabase',
            env: { GITHUB_ENABLED: 'true', GITHUB_CLIENT_ID: 'gh-id', GITHUB_SECRET: 'gh-secret' },
        })
    ).assertAccepted();

    const job = sentJob();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const auth = (yaml.load(job.files['compose.yaml']) as any).services.auth.environment;

    for (const provider of ['GOOGLE', 'GITHUB', 'DISCORD']) {
        // Defaults in the compose file, so an env file from before these settings still starts.
        expect(auth[`GOTRUE_EXTERNAL_${provider}_ENABLED`]).toBe(`\${${provider}_ENABLED:-false}`);
        expect(auth[`GOTRUE_EXTERNAL_${provider}_CLIENT_ID`]).toBe(`\${${provider}_CLIENT_ID:-}`);
        expect(auth[`GOTRUE_EXTERNAL_${provider}_SECRET`]).toBe(`\${${provider}_SECRET:-}`);
        expect(auth[`GOTRUE_EXTERNAL_${provider}_REDIRECT_URI`]).toBe('${SUPABASE_PUBLIC_URL}/auth/v1/callback');
    }

    expect(job.env).toMatchObject({
        GITHUB_ENABLED: 'true',
        GITHUB_CLIENT_ID: 'gh-id',
        GITHUB_SECRET: 'gh-secret',
        GOOGLE_ENABLED: 'false',
        GOOGLE_CLIENT_ID: '',
        GOOGLE_SECRET: '',
        DISCORD_ENABLED: 'false',
        DISCORD_CLIENT_ID: '',
        DISCORD_SECRET: '',
    });
});

test('Appwrite gets its console and API on the domain, with its own keys and health check', async () => {
    const [workspace, , url] = await templateMachine();

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'appwrite', service: 'appwrite', domain: 'appwrite.example.com' })).assertAccepted();

    const job = sentJob();
    const compose: string = job.files['compose.yaml'];

    expect(job.compose_file).toBe('compose.yaml');
    expect(job.domains).toEqual(['appwrite.example.com']);
    expect(job.health.path).toBe('/v1/health/version');
    expect(job.env._APP_DOMAIN).toBe('appwrite.example.com');
    expect(job.env._APP_OPENSSL_KEY_V1.length).toBe(32);
    expect(job.env._APP_EXECUTOR_SECRET.length).toBe(48);
    expect(job.env._APP_DB_PASS).not.toBe(job.env._APP_DB_ROOT_PASS);
    expect(compose).toContain('traefik.http.routers.appwrite_console');
    expect(compose).toContain('127.0.0.1:${PORT}:80');
    // The executor looks its own container up by hostname, so the name has to match it.
    expect(compose).toContain('container_name: exc1-${PORT}\n    hostname: exc1-${PORT}');
    // Every fixed name is keyed off the project, so a second stack on the machine is separate.
    expect(compose).toContain('traefik.constraint-label-stack=${COMPOSE_PROJECT_NAME}');
    expect(compose).toContain('traefik.docker.network=${COMPOSE_PROJECT_NAME}_appwrite');
    expect(compose).toContain('name: ${COMPOSE_PROJECT_NAME}_runtimes');
    expect(compose).toContain('name: ${COMPOSE_PROJECT_NAME}_builds');
    expect(compose).not.toContain('traefik.constraint-label-stack=appwrite');
    // Abuse protection is Appwrite's rate limiting on auth, so it stays on.
    expect(compose).toContain('_APP_OPTIONS_ABUSE: enabled');
    // The panel's wildcard reaches one level under the domain.
    expect(compose).toContain('_APP_DOMAIN_FUNCTIONS: ${_APP_DOMAIN}');
    expect(compose).toContain('Host(`*.${_APP_DOMAIN}`)');
    // Build sidecars run on the runtimes network.
    expect(compose.split('      - runtimes').length - 1).toBeGreaterThanOrEqual(2);
});

test('an install from the app installer is recorded with its app, for the admin Stats', async () => {
    const [workspace, machine, url] = await templateMachine();

    const response = (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'postgres', service: 'main-db' })).assertAccepted();

    const install = await AppInstall.query().sole();
    expect(install.template).toBe('postgres');
    expect(install.workspace_id).toBe(workspace.id);
    expect(install.machine_id).toBe(machine.id);
    expect(install.daemon_job_id).toBe(response.json('jobId'));
    expect(install.source).toBe('panel');
});

test('stacks publish to apps on the machine at its own Docker bridge, and the notes say where', async () => {
    const [workspace, machine, url] = await templateMachine();
    const owner = await ownerOf(workspace);
    await machine
        .forceFill({
            facts: {
                interfaces: [
                    { name: 'eth0', addresses: ['203.0.113.7'] },
                    { name: 'docker0', addresses: ['172.18.0.1/16', 'fe80::1'] },
                ],
            },
        })
        .save();

    const response = (await actingAs(owner).postJson(url, { template: 'postgres', service: 'main-db' })).assertAccepted();

    expect(sentJob().files['compose.yaml']).toContain('"${DOCKER_BRIDGE}:${PORT}:5432"');
    expect(sentJob().env.DOCKER_BRIDGE).toBe('172.18.0.1');
    expect(response.json('notes')).toContain('connect through 172.18.0.1 instead of 127.0.0.1');

    const page = `${workspace.url()}/machines/${machine.id}`;
    (await actingAs(owner).get(page)).assertInertia((p) => p.missing('templates'));
    // loadDeferredProps(): the partial reload the client makes for the deferred group.
    const deferred = await actingAs(owner)
        .withHeaders({ 'X-Inertia': 'true', 'X-Inertia-Partial-Component': 'workspace/MachineShow', 'X-Inertia-Partial-Data': 'templates' })
        .get(page);
    deferred.assertInertia((p) =>
        p.where('templates', (templates: Record<string, unknown>[]) => String(templates.find((t) => t.slug === 'postgres')?.notes ?? '').includes('172.18.0.1')),
    );

    await machine.forceFill({ facts: [] }).save();
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    (await actingAs(owner).postJson(url, { template: 'postgres', service: 'other-db' })).assertAccepted();
    const recorded = Http.recorded();
    expect(JSON.parse(recorded[recorded.length - 1][0].body()).command.job.env.DOCKER_BRIDGE).toBe('172.17.0.1');
});

test('on a local test node a web service opens through its Caddy, with no tunnel', async () => {
    const [workspace, machine, url] = await templateMachine();
    config({ 'daemon.local_node_port': '8088' });
    await machine.update({ ip_address: '127.0.0.1' });

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'wordpress', service: 'blog' }))
        .assertAccepted()
        .assertJson({ url: 'http://8080.localhost:8088', tunnel: null });

    expect(sentJob().env.WP_URL).toBe('http://8080.localhost:8088');
});

test('a real machine on 127.0.0.1 gets no local address unless the local node port is set', async () => {
    config({ 'daemon.local_node_port': null });
    const machine = await MachineFactory.new().create({ ip_address: '127.0.0.1' });

    expect(machine.localAddress(3000)).toBeNull();

    config({ 'daemon.local_node_port': '8088' });
    expect(machine.localAddress(3000)).toBe('http://3000.localhost:8088');

    machine.ip_address = '203.0.113.7';
    expect(machine.localAddress(3000)).toBeNull();
});

test('WordPress installs itself with an admin account at its domain', async () => {
    const [workspace, , url] = await templateMachine();

    const response = (
        await actingAs(await ownerOf(workspace)).postJson(url, { template: 'wordpress', service: 'blog', domain: 'blog.example.com', env: { WP_TITLE: 'Field notes' } })
    ).assertAccepted();

    const job = sentJob();

    expect(job.domains).toEqual(['blog.example.com']);
    expect(job.env.WP_URL).toBe('https://blog.example.com');
    expect(job.env.WP_TITLE).toBe('Field notes');
    expect(job.env.WP_ADMIN_USER).toBe('admin');
    expect(job.env.WP_ADMIN_PASSWORD.length).toBe(20);
    expect(job.files['compose.yaml']).toContain('wp_install(');

    const keys = (response.json('generated') as { key: string }[]).map((g) => g.key);
    expect(keys).toContain('WP_ADMIN_PASSWORD');
    expect(keys).toContain('DB_PASSWORD');
});

test('an app template builds the repository with our Dockerfile behind a domain', async () => {
    const [workspace, , url] = await templateMachine();

    (
        await actingAs(await ownerOf(workspace)).postJson(url, {
            template: 'laravel',
            service: 'shop',
            repo: 'https://github.com/example/shop.git',
            commit: 'b'.repeat(40),
            domain: 'shop.example.com',
            env: { DB_CONNECTION: 'pgsql' },
            extra_env: 'MAIL_MAILER=log\n# comments are skipped',
        })
    ).assertAccepted();

    const job = sentJob();

    expect(job.repo).toBe('https://github.com/example/shop.git');
    expect(job.dockerfile).toBe('.serveros/Dockerfile');
    expect(job.files).toHaveProperty(['.serveros/Dockerfile']);
    expect(job.port).toBe(8080);
    expect(job.health.path).toBe('/up');
    expect(job.domains).toEqual(['shop.example.com']);
    expect(job.env.APP_URL).toBe('https://shop.example.com');
    expect(job.env.APP_KEY.startsWith('base64:')).toBe(true);
    expect(job.env.DB_CONNECTION).toBe('pgsql');
    expect(job.env.MAIL_MAILER).toBe('log');
});

test('a Discord bot builds from its repository with the token, and no web page or domain to check', async () => {
    const [workspace, , url] = await templateMachine();

    (
        await actingAs(await ownerOf(workspace)).postJson(url, {
            template: 'discord-js',
            service: 'bot',
            repo: 'https://github.com/example/bot.git',
            commit: 'e'.repeat(40),
            domain: 'bot.example.com',
            env: { DISCORD_TOKEN: 'secret-token' },
        })
    ).assertAccepted();

    const job = sentJob();

    expect(job.dockerfile).toBe('.serveros/Dockerfile');
    expect(job.health).toBeNull();
    expect(job.domains).toEqual([]);
    expect(job.env.DISCORD_TOKEN).toBe('secret-token');
    expect(job.env.START_COMMAND).toBe('npm start');
});

test('a Discord bot needs its token', async () => {
    const [workspace, , url] = await templateMachine();

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'discord-py', service: 'bot', repo: 'https://github.com/example/bot.git', commit: 'e'.repeat(40) }))
        .assertUnprocessable()
        .assertJsonValidationErrors('env.DISCORD_TOKEN');
});

test('public build variables reach the build, secrets stay at runtime only', async () => {
    const [workspace, , url] = await templateMachine();

    (
        await actingAs(await ownerOf(workspace)).postJson(url, {
            template: 'nextjs',
            service: 'web',
            repo: 'https://github.com/example/web.git',
            commit: 'd'.repeat(40),
            extra_env: 'NEXT_PUBLIC_API_URL=https://api.example.com\nNEXT_PUBLIC_NAME=Say "hi"\nDATABASE_URL=postgres://secret@db/app',
        })
    ).assertAccepted();

    const job = sentJob();
    const build: string = job.files['.env.production.local'] ?? '';

    expect(build).toContain('NEXT_PUBLIC_API_URL="https://api.example.com"');
    expect(build).toContain('NEXT_PUBLIC_NAME="Say \\"hi\\""');
    expect(build).not.toContain('DATABASE_URL');
    expect(job.env.DATABASE_URL).toBe('postgres://secret@db/app');
});

test('an app template without a commit deploys the default branch’s latest, a branch takes its own, and it says which', async () => {
    const [workspace, , url] = await templateMachine();
    config({ 'services.github.token': null });
    Http.fake({
        'api.github.com/repos/example/shop': Http.response({ default_branch: 'main' }),
        'api.github.com/repos/example/shop/commits/main': Http.response({ sha: 'd'.repeat(40) }),
        'api.github.com/repos/example/shop/commits/develop': Http.response({ sha: 'e'.repeat(40) }),
    });
    const payload = { template: 'laravel', service: 'shop', repo: 'https://github.com/example/shop.git' };
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(url, payload)).assertAccepted().assertJsonPath('commit', 'd'.repeat(40));
    expect(sentJob().commit).toBe('d'.repeat(40));

    (await actingAs(owner).postJson(url, { ...payload, service: 'shop-develop', commit: 'develop' })).assertAccepted().assertJsonPath('commit', 'e'.repeat(40));
    const commands = commandRequests();
    expect(commands[commands.length - 1].get('command').job.commit).toBe('e'.repeat(40));
});

test('refs from other Git hosts stop at 8 MB, whatever the status', async () => {
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            override async resolve(): Promise<string[]> {
                return ['93.184.215.14'];
            }
        })(),
    );
    // Like curl, the cap aborts the download once the response has started.
    let status = 200;
    Http.fake((request: ClientRequest, options: Record<string, unknown>) => {
        try {
            (options.progress as (a: number, b: number, c: number, d: number) => void)(9 * 1024 * 1024, 1024, 0, 0);
        } catch {
            throw new RequestException(new ClientResponse({ status, headers: [], body: '' }));
        }

        return Http.response('');
    });

    for (status of [200, 404]) {
        await expect(RefResolver.make().resolve('https://git.example.org/acme/app.git', 'main')).rejects.toThrow(ToolError);
        await expect(RefResolver.make().resolve('https://git.example.org/acme/app.git', 'main')).rejects.toThrow('too many branches and tags');
    }
});

test('app templates need a repository, and game servers need the EULA accepted', async () => {
    const [workspace, , url] = await templateMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(url, { template: 'laravel', service: 'shop' }))
        .assertUnprocessable()
        .assertJsonValidationErrors(['repo'])
        .assertJsonMissingValidationErrors(['commit']);

    (await actingAs(owner).postJson(url, { template: 'minecraft-java', service: 'survival' })).assertUnprocessable().assertJsonValidationErrors(['env.EULA']);

    (await actingAs(owner).postJson(url, { template: 'nope', service: 'x' })).assertUnprocessable().assertJsonValidationErrors(['template']);

    (await actingAs(owner).postJson(url, { template: 'node', service: 'x', repo: 'https://github.com/a/b.git', commit: 'c'.repeat(40), extra_env: 'not a pair' }))
        .assertUnprocessable()
        .assertJsonValidationErrors(['extra_env']);

    Http.assertNotSent((request: ClientRequest) => request.url().endsWith('/commands'));

    (await actingAs(owner).postJson(url, { template: 'minecraft-java', service: 'survival', env: { EULA: 'true' } })).assertAccepted();

    expect(sentJob().env.EULA).toBe('TRUE');
});

test('viewers cannot deploy templates', async () => {
    const [workspace, , url] = await templateMachine();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    (await actingAs(viewer).postJson(url, { template: 'redis', service: 'cache' })).assertForbidden();
});

test('without a domain a web service has no public URL, only its local address and a tunnel', async () => {
    const [workspace, , url] = await templateMachine();

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'umami', service: 'stats' }))
        .assertAccepted()
        .assertJson({ url: null, localUrl: 'http://127.0.0.1:3000', tunnel: 'ssh -N -L 3000:127.0.0.1:3000 root@203.0.113.7' });
});

test('a machine without Docker is told how to install it instead of queueing a deploy that fails', async () => {
    const [workspace, machine, url] = await templateMachine();
    const owner = await ownerOf(workspace);
    await machine.forceFill({ inventory: { services: [{ key: 'systemd:nginx.service' }] }, facts: { os: 'Ubuntu' } }).save();

    (await actingAs(owner).postJson(url, { template: 'redis', service: 'cache' }))
        .assertUnprocessable()
        .assertJsonPath('errors.form.0', (message: string) => message.includes('get.docker.com'));

    await machine.forceFill({ facts: { os: 'Ubuntu', docker_version: '27.3.1' } }).save();
    (await actingAs(owner).postJson(url, { template: 'redis', service: 'cache' })).assertAccepted();
});

test('a pasted URL in the domain box becomes its host', async () => {
    const [workspace, , url] = await templateMachine();

    (
        await actingAs(await ownerOf(workspace)).postJson(url, {
            template: 'nextjs',
            service: 'web',
            repo: 'https://github.com/example/web.git',
            commit: 'e'.repeat(40),
            domain: 'https://Unemployment66.com/',
        })
    ).assertAccepted();

    expect(sentJob().domains).toEqual(['unemployment66.com']);
});

test('a template with a slow first start gives its health check longer', async () => {
    const [workspace, , url] = await templateMachine();

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'open-webui', service: 'chat' })).assertAccepted();

    expect(sentJob().health).toMatchObject({ path: '/health', retries: 20 });
});

test('the deploy dialog learns which names and ports are taken, so a second database gets its own', async () => {
    const [workspace, machine, url] = await templateMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(url, { template: 'postgres', service: 'postgres' })).assertAccepted();
    await machine
        .forceFill({
            inventory: {
                services: [
                    { key: 'docker:abc', name: 'serveros-postgres-postgres-1', details: { compose_project: 'serveros-postgres' } },
                    { key: 'docker:def', name: '/serveros-shop-0123456789ab', details: [] },
                    { key: 'systemd:nginx.service', name: 'nginx' },
                ],
                listeners: [
                    { address: '0.0.0.0', port: 80, proto: 'tcp' },
                    { address: '127.0.0.1', port: 5432, proto: 'tcp' },
                ],
            },
        })
        .save();

    (await actingAs(owner).getJson(`${url}/taken`)).assertOk().assertExactJson({
        services: ['postgres', 'shop'],
        ports: [80, 5432],
        proxy: null,
        canChooseProxy: false,
        canUseExternalProxy: false,
        canChooseHttps: false,
        freeAddress: '203-0-113-7.sslip.io',
        canDeployBuild: false,
        canInspect: false,
        docker: { installed: true, canInstall: false },
        domains: [],
        machines: [{ id: machine.id, name: machine.name, provider: machine.provider, online: true, canDeployBuild: false }],
    });

    (await actingAs(await UserFactory.new().create()).getJson(`${url}/taken`)).assertForbidden();
});

test('the deploy dialog can install a template that ships its own Compose file, sending the fields it leaves empty as null', async () => {
    const [workspace, , url] = await templateMachine();

    // What DeployServiceDialog posts for Excalidraw: every field the template doesn't use comes through as null.
    (
        await actingAs(await ownerOf(workspace)).postJson(url, {
            template: 'excalidraw',
            service: 'excalidraw',
            port: 8085,
            repo: null,
            commit: null,
            health_path: null,
            compose_file: null,
            domain: null,
            proxy: null,
        })
    ).assertAccepted();

    expect(sentJob().compose_file).toBe('compose.yaml');
});

test("a template that doesn't run a Compose file from the repository still turns down a compose_file", async () => {
    const [workspace, , url] = await templateMachine();

    (await actingAs(await ownerOf(workspace)).postJson(url, { template: 'excalidraw', service: 'excalidraw', compose_file: 'docker/compose.yaml' }))
        .assertUnprocessable()
        .assertJsonValidationErrors('compose_file');
});

test('Laravel Rust and Laravel Go apps are told apart from plain Rust and Go', () => {
    const detector = RepositoryDetector.make();

    const rust = detector.match(['Cargo.toml', 'package.json'], {
        'Cargo.toml': '[package]\nname = "example-app"\n\n[dependencies]\nlaravel-rust = { version = "0.1", features = ["database-postgres"] }\ntokio = "1"\n',
    });
    const go = detector.match(['go.mod', 'package.json'], { 'go.mod': 'module app\n\ngo 1.27\n\nrequire go.laravel.com v0.1.1\n' });

    expect(rust).toMatchObject({ template: 'laravel-rust', framework: 'Laravel Rust', type: RepositoryDetector.TYPE_WEB });
    expect(go).toMatchObject({ template: 'laravel-go', framework: 'Laravel Go', type: RepositoryDetector.TYPE_WEB });
    expect(detector.match(['Cargo.toml'], { 'Cargo.toml': '[dependencies]\naxum = "0.8"\n' })!.template).toBe('rust');
    expect(detector.match(['go.mod'], { 'go.mod': 'module shop\n\ngo 1.23\n' })!.template).toBe('go');

    for (const slug of ['laravel-rust', 'laravel-go']) {
        const template = ServiceTemplateCatalog.make().find(slug)!;

        expect(template.port).toBe(8000);
        expect(template.health).toBe('/up');
        const keys = template.env.map((field) => field.key);
        for (const key of ['APP_KEY', 'APP_URL', 'DATABASE_URL']) expect(keys).toContain(key);
        expect(template.files['.serveros/Dockerfile']).toContain('SERVER_HOST=0.0.0.0');
        expect(template.files['.serveros/Dockerfile']).toContain('migrate --force');
    }
});

test('Cloudflare setup copy belongs to its template and is optional for other apps', () => {
    const { cloudflare_notes: _notes, setup_warnings: _warnings, ...data } = templateData.orangepost;
    const template = ServiceTemplate.fromArray('another-app', {
        ...data,
        name: 'Another app',
        cloudflare_notes: 'Deploy Another app with its own bindings.',
        setup_warnings: ['This app needs its own public domain.'],
    });

    expect(template.toPageProps()).toMatchObject({
        cloudflareNotes: 'Deploy Another app with its own bindings.',
        setupWarnings: ['This app needs its own public domain.'],
    });
    expect(ListTemplates.full(template)).toMatchObject({ cloudflareNotes: template.cloudflareNotes, setupWarnings: template.setupWarnings });
    expect(ServiceTemplate.fromArray('plain-app', data).toPageProps()).toMatchObject({ cloudflareNotes: null, setupWarnings: [] });
});

test('both OrangePost deployment destinations use the same immutable upstream revision', () => {
    const template = ServiceTemplateCatalog.make().find('orangepost')!;
    const revision = /orangepost\/tar.gz\/([a-f0-9]{40})/.exec(template.files.Dockerfile)![1];

    expect(template.cloudflareUrl!.endsWith(`/tree/${revision}`)).toBe(true);
});

void Machine;
