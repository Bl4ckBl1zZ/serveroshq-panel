/** tests/Feature/DeployDialogTest.php */
import crypto, { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import { expect, test } from 'vitest';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { DeploySource } from '@/server/models/DeploySource';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, call, config, postJson } from '@tests/harness';
import { fakeGateway, lastSentJob, makeZip, ownerOf } from './AppsDeploy.helpers';

test('the deploy dialog can offer every machine in the workspace to run on', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1', provider: 'Hetzner' });
    await web.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();
    const db = await MachineFactory.new().for(workspace).create({ name: 'db-1', provider: 'DigitalOcean' });
    await MachineFactory.new().create({ name: 'someone-elses' });

    (await actingAs(await ownerOf(workspace)).getJson(`${workspace.url()}/machines/${web.id}/deploy/taken`))
        .assertOk()
        .assertJsonPath('machines', [
            { id: db.id, name: 'db-1', provider: 'DigitalOcean', online: false, canDeployBuild: false },
            { id: web.id, name: 'web-1', provider: 'Hetzner', online: true, canDeployBuild: false },
        ]);
});

function githubAppConfigured(): void {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    config({
        'services.github_app': { id: '12345', slug: 'serveros', client_id: 'Iv1.abc', client_secret: 'shh', private_key: Buffer.from(pem).toString('base64') },
    });
}

test('the repository picker names the connected GitHub accounts, who connected them, and each repository’s language', async () => {
    githubAppConfigured();
    const workspace = await WorkspaceFactory.new().create();
    const sam = await UserFactory.new().create({ name: 'Sam Carter' });
    await workspace.githubInstallations().create({ installation_id: 777, account_login: 'acme', account_type: 'Organization', connected_by: sam.id });
    Http.fake({
        'api.github.com/app/installations/777/access_tokens': Http.response({ token: 'ghs_list' }, 201),
        'api.github.com/installation/repositories*': Http.response({
            repositories: [
                { id: 1, full_name: 'acme/shop', private: true, default_branch: 'main', pushed_at: '2026-11-26T10:00:00Z', language: 'PHP' },
                { id: 2, full_name: 'acme/notes', private: false, default_branch: 'main', pushed_at: '2026-11-20T10:00:00Z', language: null },
            ],
        }),
    });

    (await actingAs(await ownerOf(workspace)).getJson(workspace.url() + '/github/repositories'))
        .assertOk()
        .assertJsonPath('connected', true)
        .assertJsonPath('accounts', [{ login: 'acme', type: 'Organization', connectedBy: 'Sam Carter' }])
        .assertJsonPath('repositories.0.name', 'acme/shop')
        .assertJsonPath('repositories.0.language', 'PHP')
        .assertJsonPath('repositories.1.language', null);
});

test('without a connected account the repository picker lists nothing', async () => {
    githubAppConfigured();
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).getJson(workspace.url() + '/github/repositories'))
        .assertOk()
        .assertJson({ connected: false, accounts: [], repositories: [] });
});

test('an uploaded Laravel app says which PHP it asks for, for the dialog’s detected chips', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const bytes = await makeZip({
        'shop/composer.json': JSON.stringify({ require: { php: '^8.4', 'laravel/framework': '^10.0' } }),
        'shop/artisan': '<?php',
    });
    const base = `${workspace.url()}/machines/${machine.id}/sources`;

    const id = (await actingAs(await ownerOf(workspace)).postJson(base, { filename: 'shop.zip', size: bytes.length })).assertCreated().json('id');
    (await call('POST', `${base}/${id}/chunk?offset=0`, {}, {}, {}, { CONTENT_TYPE: 'application/octet-stream', HTTP_ACCEPT: 'application/json' }, bytes)).assertOk();

    (await postJson(`${base}/${id}/finish`))
        .assertOk()
        .assertJsonPath('template', 'laravel')
        .assertJsonPath('php', '8.3')
        .assertJsonPath('healthPath', '/')
        .assertJsonPath('upload.filename', 'shop.zip');

    fs.rmSync((await DeploySource.query().sole()).directory(), { recursive: true, force: true });
});

test('what the dialog sends for a scanned Laravel 10 app keeps its PHP, checks / for health and carries its build settings', async () => {
    fakeGateway(
        {
            'api.github.com/repos/acme/shop': Http.response({ default_branch: 'main' }),
            'api.github.com/repos/acme/shop/commits/*': Http.response({ sha: 'c'.repeat(40) }),
            '*': Http.response(null, 404),
        },
        { 'services.github.token': null },
    );
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '203.0.113.7' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: '0.1.1-pre.51', facts: { docker_version: '27.1' } }).save();

    // As DeployServiceDialog posts it after a scan: the detection's php and health path, the
    // branch, the template's settings, a .env as the dialog writes one, a setting kept to the
    // build, and only what Advanced changed.
    (
        await actingAs(await ownerOf(workspace)).postJson(`${workspace.url()}/machines/${machine.id}/deploy`, {
            template: 'laravel',
            service: 'shop',
            port: null,
            repo: 'https://github.com/acme/shop.git',
            commit: 'c'.repeat(40),
            branch: 'main',
            health_path: '/',
            compose_file: null,
            base_dir: null,
            php: '8.1',
            domain: null,
            wildcard: false,
            proxy: null,
            https: null,
            env: { APP_KEY: '', APP_ENV: 'production', APP_DEBUG: 'false', APP_URL: '', DB_CONNECTION: 'sqlite', LOG_CHANNEL: 'stderr' },
            extra_env: 'APP_NAME=Shop\nMAIL_FROM_NAME="\\${APP_NAME}"\nCERT="one\\ntwo"\nNPM_TOKEN=abc',
            env_flags: { NPM_TOKEN: 'build' },
            free_address: true,
            build: {
                volumes: [{ name: 'storage', path: '/var/www/html/storage' }],
                release_command: 'php artisan migrate --force',
                health: { enabled: true, path: '/', expected_status: 0, start_period_secs: 120 },
            },
        })
    )
        .assertAccepted()
        .assertJsonPath('domain', 'shop.203-0-113-7.sslip.io')
        .assertJsonPath('appUrl', workspace.url(`/machines/${machine.id}/services/app:shop`));

    const job = lastSentJob()!;

    expect(job.health).toMatchObject({ path: '/', expected_status: 0, start_period_secs: 120 });
    expect(job.files['.serveros/Dockerfile']).toContain('serversideup/php:8.1-');
    expect(job.volumes).toEqual([{ name: 'storage', path: '/var/www/html/storage' }]);
    expect(job.release_command).toBe('php artisan migrate --force');
    expect(job.domains).toEqual(['shop.203-0-113-7.sslip.io']);
    expect(job.env).toMatchObject({ APP_NAME: 'Shop', MAIL_FROM_NAME: '${APP_NAME}', CERT: 'one\ntwo', APP_ENV: 'production' });
    expect(job.env).not.toHaveProperty('NPM_TOKEN');
    expect(String(job.env.APP_KEY).startsWith('base64:')).toBe(true);
    expect(job.build.args).toHaveProperty('NPM_TOKEN');
});
