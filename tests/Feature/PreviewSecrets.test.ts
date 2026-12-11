/**
 * tests/Feature/PreviewSecretsTest.php
 *
 * A pull request's preview runs code anyone who can push a branch wrote, so nothing it is
 * given may hold one of Production's secrets: not the running app's settings, and not what
 * its build gets (build arguments, the build's env file), which the pull request's own
 * Dockerfile reads.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { Auth } from '@/server/auth';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { BuildSettings } from '@/server/support/Deploys/BuildSettings';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { Previews } from '@/server/support/Projects/Previews';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, call, config, type TestResponse } from '@tests/harness';
import { FakeOpenBao } from '@tests/Support/FakeOpenBao';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const PVW_PROD = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const PVW_PR_HEAD = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const PVW_DAEMON = '0.1.1-pre.60';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

function pvwGateway(more: Record<string, unknown> = {}): void {
    config({
        'serveros.coming_soon': false,
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
        'services.github.token': null,
        'services.github_app.webhook_secret': 'hook-secret',
    });
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        ...more,
        '*': Http.response(null, 404),
    } as never);
}

async function pvwMachine(workspace: Workspace, name: string, ip: string, services: Row[] = []): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name, ip_address: ip });
    await machine.forceFill({
        uid: randomUUID(),
        last_seen_at: now(),
        daemon_version: PVW_DAEMON,
        inventory: { services },
        facts: { docker_version: '27.3.1', interfaces: [{ name: 'docker0', addresses: ['172.17.0.1/16'] }] },
    }).save();

    return machine;
}

/** A finished deploy, as the daemon would have reported it. */
async function pvwDeployed(machine: Machine, service: string, job: Row, state = 'succeeded'): Promise<DaemonJob> {
    const workspace = (await machine.related<Workspace>('workspace'))!;

    return (await DaemonJob.query().create({
        id: randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service,
        state,
        command: { job },
        result: [],
    })) as DaemonJob;
}

/** Every job the panel sent to the gateway, as sent (with what is added at send time). */
function pvwSent(service: string | null = null, type = 'deploy'): Row[] {
    return Http.recorded()
        .map(([request]) => request)
        .filter((request) => request.url().endsWith('/commands'))
        .map((request) => (JSON.parse(request.body()) as Row).command.job as Row)
        .filter((job) => (job.type ?? null) === type && (service === null || (job.service ?? null) === service));
}

/** A pull_request event signed with the GitHub App's webhook secret, as GitHub sends it. */
function pvwPullRequest(action: string, number: number, head: string, headRepo = 'acme/shop'): Promise<TestResponse> {
    const body = JSON.stringify({
        action,
        installation: { id: 42 },
        repository: { full_name: 'acme/shop' },
        pull_request: { number, title: 'Tidy the cart', head: { sha: head, repo: { full_name: headRepo } } },
    });

    return call('POST', '/api/github/webhook', {}, {}, {}, {
        CONTENT_TYPE: 'application/json',
        HTTP_X_GITHUB_EVENT: 'pull_request',
        HTTP_X_HUB_SIGNATURE_256: 'sha256=' + createHmac('sha256', 'hook-secret').update(body).digest('hex'),
    }, body);
}

/**
 * A project whose Production runs "shop" from github.com/acme/shop, built from the
 * repository's Dockerfile (or as spec says), with pull request previews turned on by the
 * owner through the dashboard route.
 */
async function pvwPreviewProject(spec: Row = {}, sameMachine = false): Promise<[Workspace, Project, Machine, Machine, string]> {
    pvwGateway();
    const workspace = await WorkspaceFactory.new().create();
    const web = await pvwMachine(workspace, 'web-1', '203.0.113.10', [
        { key: 'docker:shop', name: 'serveros-shop-aaaaaaaaaaaa', kind: 'app', status: 'running', details: [] },
    ]);
    const stage = sameMachine ? web : await pvwMachine(workspace, 'stage-1', '203.0.113.30');
    const base = workspace.url();
    const owner = await ownerOf(workspace);

    await pvwDeployed(web, 'shop', {
        type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: PVW_PROD,
        dockerfile: 'Dockerfile', files: [], domains: ['shop.example.com'], port: 3000,
        env: { APP_ENV: 'production', PORT: '3000' },
        build: { method: 'dockerfile' },
        ...spec,
    });

    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    await project.production();
    (await actingAs(owner).post(base + `/projects/${project.uid}/nodes`, { machine: web.id, name: 'shop' })).assertRedirect();
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'acme', account_type: 'Organization' });
    (await actingAs(owner).patch(base + `/projects/${project.uid}/previews`, {
        enabled: true, repo: 'acme/shop', machine: stage.id, copy_data: false, domain: 'preview.example.com', limit: 3,
    })).assertSessionHasNoErrors();
    await Auth.logout();

    return [workspace, (await project.fresh())!, web, stage, base];
}

const PVW_STRIPE = 'sk_' + 'live_xxxxxxxxxxxxxxxxxxxxxxxx';

const PVW_DATABASE = 'postgres://shop:hunter2@db.internal:5432/shop';

async function pvwSaveSettings(workspace: Workspace, web: Machine, base: string): Promise<void> {
    (await actingAs(await ownerOf(workspace)).putJson(base + `/machines/${web.id}/apps/shop/env`, { set: {
        STRIPE_SECRET_KEY: PVW_STRIPE,
        DATABASE_URL: PVW_DATABASE,
        MAIL_HOST: 'smtp.example.com',
        NEXT_PUBLIC_SITE: 'https://shop.example.com',
        NEXT_PUBLIC_MAPS_KEY: 'AIza' + 'm'.repeat(35),
    } })).assertSuccessful();
    const deploy = (await DaemonJob.query().where('machine_id', web.id).where('service', 'shop').where('state', 'queued').sole()) as DaemonJob;
    // Production's own build still gets every setting.
    const job = (deploy.command as Row).job as Row;
    expect(job.build.args.STRIPE_SECRET_KEY).toBe(PVW_STRIPE);
    expect(job.files[BuildSettings.BUILD_ENV_FILE]).toContain('NEXT_PUBLIC_MAPS_KEY');
    await deploy.forceFill({ state: 'succeeded', finished_at: now() }).save();
    await Auth.logout();
}

test('a preview’s build gets none of Production’s secrets, as its running app gets none', async () => {
    const [workspace, , web, stage, base] = await pvwPreviewProject({ release_command: 'curl -fsS https://deploy:s3cret@hooks.example.com/released', post_deploy_command: 'php artisan optimize' });
    await pvwSaveSettings(workspace, web, base);

    (await pvwPullRequest('opened', 77, PVW_PR_HEAD)).assertStatus(202).assertJson({ projects: 1 });

    const preview = pvwSent('shop-pr-77').at(-1);
    expect(preview).toBeDefined();
    expect(preview!.commit).toBe(PVW_PR_HEAD);
    expect(preview!.env).not.toHaveProperty('STRIPE_SECRET_KEY');
    expect(preview!.env).not.toHaveProperty('DATABASE_URL');
    expect(preview!.env.MAIL_HOST).toBe('smtp.example.com');
    // The build keeps what isn't a secret, and nothing else.
    expect(preview!.build.args).toHaveProperty('MAIL_HOST');
    expect(preview!.build.args).toHaveProperty('NEXT_PUBLIC_SITE');
    expect(preview!.build.args).not.toHaveProperty('STRIPE_SECRET_KEY');
    expect(preview!.build.args).not.toHaveProperty('DATABASE_URL');
    expect(preview!.build.args).not.toHaveProperty('NEXT_PUBLIC_MAPS_KEY');
    expect(preview!.files[BuildSettings.BUILD_ENV_FILE]).toBe('NEXT_PUBLIC_SITE="https://shop.example.com"\n');
    // A command with a secret typed into it doesn't come along; an ordinary one does.
    expect(preview).not.toHaveProperty('release_command');
    expect(preview!.post_deploy_command).toBe('php artisan optimize');

    // Not anywhere in what was sent or kept, whatever the field.
    const stored = (await DaemonJob.query().where('machine_id', stage.id).where('service', 'shop-pr-77').sole()) as DaemonJob;
    for (const everything of [JSON.stringify(preview), JSON.stringify(stored.command)]) {
        expect(everything).not.toContain(PVW_STRIPE);
        expect(everything).not.toContain('hunter2');
        expect(everything).not.toContain('s3cret');
        expect(everything).not.toContain('AIza');
    }
});

test('a later push to the pull request builds without them too, even for a preview opened before this was fixed', async () => {
    const [workspace, , web, stage, base] = await pvwPreviewProject();
    await pvwSaveSettings(workspace, web, base);

    (await pvwPullRequest('opened', 78, PVW_PR_HEAD)).assertStatus(202);
    const first = (await DaemonJob.query().where('machine_id', stage.id).where('service', 'shop-pr-78').sole()) as DaemonJob;
    // As an older panel left it: Production's build arguments, copied whole.
    const command = structuredClone(first.command) as Row;
    command.job.build.args = { MAIL_HOST: 'smtp.example.com', STRIPE_SECRET_KEY: PVW_STRIPE, DATABASE_URL: PVW_DATABASE };
    command.job.files = { [BuildSettings.BUILD_ENV_FILE]: 'NEXT_PUBLIC_MAPS_KEY="AIza' + 'm'.repeat(35) + '"\n' };
    await first.forceFill({ command, state: 'succeeded' }).save();

    const next = 'c'.repeat(40);
    (await pvwPullRequest('synchronize', 78, next)).assertStatus(202);

    const again = pvwSent('shop-pr-78').at(-1)!;
    expect(again.commit).toBe(next);
    expect(again.build.args).toEqual({ MAIL_HOST: 'smtp.example.com' });
    expect(again.env).not.toHaveProperty('STRIPE_SECRET_KEY');
    const everything = JSON.stringify(again);
    expect(everything).not.toContain(PVW_STRIPE);
    expect(everything).not.toContain('hunter2');
    expect(everything).not.toContain('AIza');
});

test('a preview whose build settings were all secrets is given no build arguments', () => {
    const spec = Previews.withoutSecrets({
        env: { API_TOKEN: 'abc', PORT: '3000' },
        build: { method: 'dockerfile', args: { API_TOKEN: 'abc' }, build_command: 'npm run build' },
        files: [],
    });

    expect(spec.env).toEqual({ PORT: '3000' });
    expect(spec.build).toEqual({ method: 'dockerfile', build_command: 'npm run build' });
});

test('a setting that points at a secret in OpenBao never reaches a preview, whatever its name', async () => {
    // An OpenBao the preview's machine could fetch from, and names that look like neither a secret nor a connection, so only the bao:// value can keep them out.
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(): Promise<string[]> {
                return ['93.184.215.14'];
            }
        })(),
    );
    const bao = FakeOpenBao.install();
    bao.secrets = { 'secret/data/shop': { checkout_url: 'value-the-preview-never-sees', site: 'value-the-preview-never-sees' } };
    const [workspace, , , stage] = await pvwPreviewProject({
        env: { APP_ENV: 'production', PORT: '3000', CHECKOUT_URL: 'bao://secret/shop#checkout_url' },
        build: { method: 'dockerfile', args: { SITE_URL: 'bao://secret/shop#site', MAIL_HOST: 'smtp.example.com' } },
    });
    const credentials = { url: 'https://bao.example.com:8200', secret: FakeOpenBao.TOKEN, mount: 'secret', namespace: '' };
    await Integration.query().create({
        workspace_id: workspace.id,
        provider: 'openbao',
        label: 'bao.example.com',
        status: Integration.CONNECTED,
        fingerprint: Integration.fingerprintOf('openbao', credentials),
        credentials,
        meta: { address: credentials.url, mount: 'secret', kv: 2, namespace: null, auth: 'token' },
    });
    await stage.forceFill({ deploy_secrets: true }).save();

    (await pvwPullRequest('opened', 79, PVW_PR_HEAD)).assertStatus(202);

    const preview = pvwSent('shop-pr-79').at(-1);
    expect(preview).toBeDefined();
    expect(preview!.env).toStrictEqual({ APP_ENV: 'production', PORT: '3000' });
    expect(preview).not.toHaveProperty('secrets');
    expect(preview!.build.args).toStrictEqual({ MAIL_HOST: 'smtp.example.com' });
    expect(bao.wrapped).toEqual([]);
    expect(JSON.stringify((await DaemonJob.query().where('service', 'shop-pr-79').sole()).command)).not.toContain('bao://');
});
