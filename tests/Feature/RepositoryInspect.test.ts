/** tests/Feature/RepositoryInspectTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { RepositoryDetector } from '@/server/support/ServiceTemplates/RepositoryDetector';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, pestTest } from '@tests/harness';
import { fakeGateway, ownerOf } from './AppsDeploy.helpers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

async function inspectMachine(version = '0.1.1-pre.51'): Promise<[Workspace, Machine]> {
    fakeGateway();
    config({ 'daemon.short_job_wait_secs': 0 });
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: version }).save();

    return [workspace, machine];
}

test('detection reads the port a Dockerfile exposes and the settings a .env.example lists', () => {
    const found = RepositoryDetector.make().describe(['Dockerfile', '.env.example'], {
        Dockerfile: 'FROM node:22\nEXPOSE 8080/tcp\nCMD ["node", "server.js"]',
        '.env.example': '# Fill these in\nDATABASE_URL=postgres://localhost/app\nexport API_KEY=""',
    }) as Bag;

    expect(found.template).toBe('custom-dockerfile');
    expect(found.port).toBe(8080);
    expect(found.reasons).toContain('Its Dockerfile exposes port 8080, so that’s the one served.');
    expect(found.envExample).toEqual({
        file: '.env.example',
        variables: [
            { name: 'DATABASE_URL', value: 'postgres://localhost/app' },
            { name: 'API_KEY', value: '' },
        ],
    });
});

pestTest(
    'code no template knows builds with Railpack, saying what it found, unless the daemon is too old',
    {
        'a Python worker': [{ 'requirements.txt': 'requests\nrq', '.python-version': '3.12', 'uv.lock': '' }, 'Python', { language: 'Python', packageManager: 'uv', version: '3.12' }],
        Sinatra: [{ Gemfile: "gem 'sinatra'" }, 'Ruby', { language: 'Ruby', framework: 'Sinatra', packageManager: 'bundler' }],
        'plain Elixir': [{ 'mix.exs': 'defp deps, do: []' }, 'Elixir', { language: 'Elixir', packageManager: 'mix' }],
        'a Procfile': [{ Procfile: 'web: ./start.sh --port $PORT' }, 'Procfile', { startCommand: './start.sh --port $PORT' }],
        'nothing at all': [{ 'README.md': '# hi' }, 'Your own code', {}],
    },
    async (files: Record<string, string>, framework: string, hint: Bag) => {
        const detector = RepositoryDetector.make();

        const found = detector.describe(Object.keys(files), files) as Bag;
        expect(found.detected).toBe(true);
        expect(found.template).toBe('auto-build');
        expect(found.framework).toBe(framework);
        expect(found.railpack).toMatchObject(hint);

        const old = detector.describe(Object.keys(files), files, null, false) as Bag;
        expect(old.detected).toBe(false);
        expect(old.template).toBeNull();
        expect(old.needsUpdate).toContain('Update the ServerOS daemon');
        expect(old.railpack).toMatchObject(hint);
    },
);

test('a framework keeps its own template, and Railpack’s view comes along for the dialog', () => {
    const found = RepositoryDetector.make().describe(['package.json', 'pnpm-lock.yaml', '.nvmrc'], { 'package.json': '{"dependencies":{"next":"15"}}', '.nvmrc': '22\n' }) as Bag;

    expect(found.template).toBe('nextjs');
    expect(found.railpack).toMatchObject({ language: 'Node.js', framework: 'Next.js', packageManager: 'pnpm', version: '22' });
});

test('a repository that isn’t on GitHub is read by the machine, and the dialog polls for what it is', async () => {
    const [workspace, machine] = await inspectMachine();
    const owner = await ownerOf(workspace);
    const base = workspace.url() + `/machines/${machine.id}/deploy`;

    // GitLab projects are read through GitLab's API (GitLabTest); other hosts by the machine.
    (await actingAs(owner).postJson(workspace.url() + '/services/detect', { repository: 'https://codeberg.org/acme/shop' }))
        .assertUnprocessable()
        .assertJsonPath('inspect', true)
        .assertJsonValidationErrors('repository');

    const answer = (await actingAs(owner).postJson(base + '/inspect', { repository: 'https://gitlab.com/acme/shop/-/tree/develop/apps/web' })).assertOk().assertJsonPath('state', 'queued');
    const job = await DaemonJob.query().findOrFail(String(answer.json('jobId')));
    expect(job.kind).toBe('repo_inspect');
    expect((job.command as Bag).job).toEqual({ type: 'repo_inspect', repo: 'https://gitlab.com/acme/shop', ref: 'develop', base_dir: 'apps/web' });
    Http.assertSent((r) => r.url().endsWith('/commands') && JSON.parse(r.body()).command.job.type === 'repo_inspect');

    await job
        .forceFill({
            state: 'succeeded',
            result: {
                commit: 'e'.repeat(40),
                ref: 'develop',
                default_branch: 'main',
                truncated: false,
                files: ['go.mod', 'main.go', 'cmd/server/main.go'],
                contents: { 'go.mod': 'module shop\n\ngo 1.23\nrequire github.com/go-chi/chi v5' },
            },
        })
        .save();

    (await actingAs(owner).getJson(base + '/jobs/' + job.id))
        .assertOk()
        .assertJsonPath('state', 'succeeded')
        .assertJsonPath('detection.template', 'go')
        .assertJsonPath('detection.type', 'API')
        .assertJsonPath('detection.repo', 'https://gitlab.com/acme/shop')
        .assertJsonPath('detection.branch', 'develop')
        .assertJsonPath('detection.commit', 'e'.repeat(40))
        .assertJsonPath('detection.baseDir', 'apps/web')
        .assertJsonPath('detection.railpack.version', '1.23');

    // The repository's files aren't kept, only what they said.
    const result = (await job.fresh())!.result as Bag;
    expect(result).not.toHaveProperty('contents');
    expect(result).toHaveProperty('detection');
});

test('an SSH repository is read with the app’s deploy key, and an older daemon is told to update', async () => {
    const [workspace, machine] = await inspectMachine();
    const base = `${workspace.url()}/machines/${machine.id}/deploy`;
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(`${base}/inspect`, { repository: 'git@gitlab.com:acme/shop.git' })).assertUnprocessable().assertJsonValidationErrors('service');
    (await actingAs(owner).postJson(`${base}/inspect`, { repository: 'git@gitlab.com:acme/shop.git', service: 'shop' })).assertOk();
    const jobs = await DaemonJob.query().get();
    expect(jobs).toHaveLength(1);
    expect((jobs[0].command as Bag).job).toMatchObject({ service: 'shop', repo: 'git@gitlab.com:acme/shop.git' });

    const [other, old] = await inspectMachine('0.1.1-pre.49');
    (await actingAs(await ownerOf(other)).postJson(`${other.url()}/machines/${old.id}/deploy/inspect`, { repository: 'https://gitlab.com/acme/shop' }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ repository: 'too old to read repositories on other hosts' });
});
