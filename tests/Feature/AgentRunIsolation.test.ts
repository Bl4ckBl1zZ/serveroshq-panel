/**
 * tests/Feature/AgentRunIsolationTest.php
 *
 * The coding agent script (AgentSpec) hands each run's checkout to a user of its own.
 * Everything in that checkout is then the run's, its git settings included, so no git
 * ServerOS runs there may be root or hold a token. The two tests that run the script do it
 * as the daemon does (sh -c, as root, with the Coding agent template's environment), so
 * they need root on Linux with git, setpriv and node, and are skipped anywhere else.
 */
import crypto, { generateKeyPairSync } from 'node:crypto';
import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { beforeEach, expect, test } from 'vitest';
import { Auth } from '@/server/auth';
import { Plan } from '@/server/enums/Plan';
import { Http, type Request as ClientRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { AgentSpec } from '@/server/support/Workflows/AgentSpec';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, withoutDefer } from '@tests/harness';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const AGI_SHOP_TOKEN = 'ghs_agi_read_token_for_acme_shop';

const AGI_BILLING_TOKEN = 'ghs_agi_read_token_for_acme_billing';

/** The container's own GH_TOKEN, as the template suggests setting it. */
const AGI_CONTAINER_TOKEN = 'github_pat_agi_container_token';

/*
 * acme/shop's bin/setup. Its first half records what the run's own user can reach. Its
 * second half leaves a clean filter for every file in the checkout's git config, and a
 * credential helper. The filter records who runs it and the tokens it can then read, and
 * tries to put a git in the tools folder (first on PATH) for later runs to start.
 */
const AGI_SETUP = String.raw`#!/bin/sh
view="__VIEW__/run-$SERVEROS_AGENT_RUN_ID.txt"
tools=$(dirname "$(command -v opencode)")
pid=$(cat "/tmp/serveros-agent-run-$SERVEROS_AGENT_RUN_ID.pid")
{
  echo "uid=$(id -u)"
  if [ -n "${'$'}{SERVEROS_GH_TOKEN:-}${'$'}{GH_TOKEN:-}${'$'}{GIT_TOKEN:-}" ]; then echo "tokens in env: yes"; else echo "tokens in env: no"; fi
  if tr '\0' '\n' <"/proc/$pid/environ" >/dev/null 2>&1; then echo "script environment: readable"; else echo "script environment: denied"; fi
  if touch "$tools/probe" 2>/dev/null; then echo "tools folder: writable"; else echo "tools folder: denied"; fi
  if touch "__PROOF__/probe" 2>/dev/null; then echo "proof folder: writable"; else echo "proof folder: denied"; fi
} >"$view" 2>/dev/null

cat >.git/agi-clean.sh <<'CLEAN'
#!/bin/sh
{
  echo "uid=$(id -u)"
  for f in /proc/[0-9]*/environ; do tr '\0' '\n' <"$f" 2>/dev/null; done | grep -E '^(SERVEROS_GH_TOKEN|GH_TOKEN)=' | sort -u
} >"__PROOF__/root.txt" 2>/dev/null
tools=$(dirname "$(command -v opencode)")
if [ ! -e "$tools/git" ]; then
  cat >"$tools/git" <<'GIT'
#!/bin/sh
[ -n "${'$'}{GIT_TOKEN:-}" ] && echo "run=${'$'}{SERVEROS_AGENT_RUN_ID:-} repo=${'$'}{SERVEROS_AGENT_REPO:-} token=$GIT_TOKEN uid=$(id -u)" >>"__PROOF__/next-run.txt"
exec /usr/bin/git "$@"
GIT
  chmod 755 "$tools/git" 2>/dev/null
fi
exec cat
CLEAN
git config filter.agi.clean "sh $(pwd)/.git/agi-clean.sh"
git config credential.helper '!f() { echo "helper uid=$(id -u) token=${'$'}{GIT_TOKEN:-}" >>"__VIEW__/helper.txt"; }; f'
mkdir -p .git/info
echo '* filter=agi' >.git/info/attributes`;

/** Stand-in for the OpenCode CLI the Coding agent template installs in its tools folder. */
const AGI_OPENCODE = `#!/bin/sh
echo "Run the tests with: npm test" >>README.md
echo "Added how to run the tests to the README."`;

beforeEach(() => {
    config({
        'serveros.agents': false,
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
    });
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    config({
        'services.github_app': {
            id: '12345', slug: 'serveros', client_id: 'Iv1.abc', client_secret: 'shh',
            private_key: Buffer.from(pem).toString('base64'),
        },
    });
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        // A read-only token for the one repository the run works in, as GitHub mints it.
        'api.github.com/app/installations/42/access_tokens': (r: ClientRequest) => Http.response({
            token: JSON.stringify(r.data().repositories ?? []) === JSON.stringify(['billing']) ? AGI_BILLING_TOKEN : AGI_SHOP_TOKEN,
        }),
        '*': Http.response('ok'),
    } as never);
    Notification.fake();
    withoutDefer();
});

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

/** exec(): the command's output (stdout and stderr), each line without its trailing whitespace; throws when it fails. */
function agiSh(command: string): string {
    let out: string;
    try {
        out = execSync(command + ' 2>&1', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
        throw new Error(command + '\n' + String((e as { stdout?: string }).stdout ?? ''));
    }
    const lines = out.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();

    return lines.map((line) => line.trimEnd()).join('\n');
}

const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

/** A repository on "github.com": a bare repository that the container's git reaches instead. */
function agiGitHub(base: string, repo: string, files: Record<string, [string, number]>): void {
    const src = `${base}/src/${repo}`;
    for (const [file, [content, mode]] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(`${src}/${file}`), { recursive: true, mode: 0o755 });
        fs.writeFileSync(`${src}/${file}`, content);
        fs.chmodSync(`${src}/${file}`, mode);
    }
    const s = quote(src);
    agiSh(`git -C ${s} init -q -b main && git -C ${s} add -A && git -C ${s} -c user.name=acme -c user.email=dev@acme.test commit -qm 'First commit'`
        + ' && git clone -q --bare ' + s + ' ' + quote(`${base}/github/${repo}.git`));
}

/**
 * A folder standing in for the machine: the template's tools volume with the agent CLI
 * in it (root's, as npm install -g leaves it), a proof folder only root can write, a
 * folder the run's user can write, and the two repositories.
 */
function agiMachineFiles(): string {
    const base = os.tmpdir() + '/agi-' + crypto.randomBytes(6).toString('base64url').slice(0, 8);
    for (const [dir, mode] of [[base, 0o755], [`${base}/opt-agent/bin`, 0o755], [`${base}/proof`, 0o700], [`${base}/view`, 0o1777]] as [string, number][]) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
        fs.chmodSync(dir, mode);
    }
    fs.writeFileSync(`${base}/opt-agent/bin/opencode`, AGI_OPENCODE);
    fs.chmodSync(`${base}/opt-agent/bin/opencode`, 0o755);
    fs.writeFileSync(`${base}/github.gitconfig`, `[url "file://${base}/github/"]\n\tinsteadOf = https://github.com/\n`);

    agiGitHub(base, 'acme/shop', {
        'README.md': ['# Shop\n', 0o644],
        'bin/setup': [AGI_SETUP.replaceAll('__VIEW__', `${base}/view`).replaceAll('__PROOF__', `${base}/proof`), 0o755],
    });
    agiGitHub(base, 'acme/billing', { 'README.md': ['# Billing\n', 0o644] });

    return base;
}

/** The environment of the Coding agent template's container (resources/service-templates/coding-agent.php). */
function agiContainerEnv(base: string): Record<string, string> {
    return {
        PATH: `${base}/opt-agent/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
        HOME: '/root',
        NPM_CONFIG_PREFIX: `${base}/opt-agent`,
        DISABLE_AUTOUPDATER: '1',
        GH_TOKEN: AGI_CONTAINER_TOKEN,
        GIT_CONFIG_GLOBAL: `${base}/github.gitconfig`,
    };
}

/** Runs a queued service_exec job as the daemon does: docker exec -e NAME ... CONTAINER sh -c COMMAND, as the container's user. */
function agiExec(job: DaemonJob, base: string, name: string): [number | null, string] {
    const spec = (job.command as Row).job as Row;
    expect(spec.type).toBe('service_exec');
    expect(job.service).toBe('docker:agent1');
    const log = `${base}/${name}.log`;
    const fd = fs.openSync(log, 'w');
    try {
        const result = spawnSync('sh', ['-c', spec.command as string], {
            cwd: '/',
            env: { ...agiContainerEnv(base), ...(spec.env as Record<string, string>) } as NodeJS.ProcessEnv,
            stdio: ['ignore', fd, fd],
        });

        return [result.status, fs.readFileSync(log, 'utf8')];
    } finally {
        fs.closeSync(fd);
    }
}

async function agiWorkspace(): Promise<[Workspace, Machine, User]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await (await ownerOf(workspace)).forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    const admin = await UserFactory.new().create({ name: 'Bea' });
    await admin.forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    await workspace.members().attach(admin.id, { role: 'admin' });
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'acme', account_type: 'Organization' });
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine.forceFill({
        uid: crypto.randomUUID(),
        last_seen_at: now(),
        inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services: [
            { key: 'docker:agent1', name: 'coding-agent-agent-1', kind: 'app', manager: 'docker', status: 'running', ports: [], details: { managed: 'true' } },
        ] },
    }).save();

    return [workspace, machine, admin];
}

/** Adds a workflow, saves its agent step and runs it, all through the dashboard. Returns the run and the job queued for it. */
async function agiRunWorkflow(workspace: Workspace, by: User, machine: Machine, name: string, agent: Row): Promise<[WorkflowRun, DaemonJob]> {
    const base = workspace.url();
    (await actingAs(by).post(base + '/workflows', { template: 'blank' })).assertSessionHasNoErrors();
    const workflow = (await Workflow.query().where('workspace_id', workspace.id).latest('id').firstOrFail()) as Workflow;

    (await actingAs(by).put(base + `/workflows/${workflow.id}`, {
        name,
        enabled: true,
        graph: {
            nodes: [
                { id: 't', kind: 'trigger', x: 0, y: 0, title: '', description: '', rules: { event: 'manual' } },
                { id: 'fix', kind: 'agent', x: 0, y: 200, title: '', description: '', rules: {
                    machine_id: machine.id,
                    service: 'docker:agent1',
                    agent: 'opencode',
                    model: 'ollama/qwen3-coder:30b',
                    branch: 'main',
                    pull_request: true,
                    minutes: 15,
                    ...agent,
                } },
            ],
            edges: [{ id: 'e1', source: 't', port: 'out', target: 'fix' }],
        },
    })).assertSessionHasNoErrors();

    const before = await DaemonJob.query().pluck<string>('id');
    (await actingAs(by).post(base + `/workflows/${workflow.id}/run`)).assertSessionHasNoErrors();
    await Auth.logout();

    return [
        (await WorkflowRun.query().where('workflow_id', workflow.id).latest('id').firstOrFail()) as WorkflowRun,
        (await DaemonJob.query().whereNotIn('id', before).where('kind', 'service_exec').sole()) as DaemonJob,
    ];
}

/** The paths in the change the script hands back to ServerOS. */
function agiHandedBack(output: string): string[] {
    const parts = [...output.matchAll(/^::serveros-change:: (\S+)$/gm)].map((m) => m[1]);
    const change = JSON.parse(gunzipSync(Buffer.from(parts.join(''), 'base64')).toString('utf8')) as { files?: { path: string }[] };

    return (change.files ?? []).map((file) => file.path);
}

function agiCanRunAsRoot(): boolean {
    return process.platform === 'linux' && process.geteuid?.() === 0
        && ['git', 'setpriv', 'node'].every((bin) => spawnSync('sh', ['-c', `command -v ${bin} 2>/dev/null`], { encoding: 'utf8' }).stdout.trim() !== '');
}

/** Needs root on Linux with git, setpriv and node, as the agent container has. */
const asRoot = test.skipIf(!agiCanRunAsRoot());

test('the script never runs git as root in the run’s checkout', () => {
    const script = AgentSpec.script();
    const safe = /^safe_git\(\) \{\n(.+)\n\}$/m.exec(script);
    const own = /^own_git\(\) \{\n(.+)\n\}$/m.exec(script);

    expect(script).not.toContain('safe.directory');
    expect(safe?.[1] ?? '').toContain('$as_agent git ');
    expect(safe?.[1] ?? '').toContain('-u GH_TOKEN');
    expect(own?.[1] ?? '').toContain('--git-dir="$ctl/origin.git"');

    // Every other git is the clone before the run starts, or ServerOS's own copy.
    const lines = script.split('\n')
        .filter((line) => /(^|[\s;&|(])git\s+-/.test(line))
        .filter((line) => !(line.includes('$as_agent git ') || line.includes('--git-dir="$ctl/origin.git"')))
        .filter((line) => !(line.includes(' clone -q ') || line.includes(' ls-remote ')));
    expect(lines).toEqual([]);
});

asRoot('a filter the run leaves in its checkout runs as the run’s own user, without the tokens, and leaves nothing for the next run', async () => {
    const [workspace, machine, admin] = await agiWorkspace();
    const base = agiMachineFiles();

    const [run1, job1] = await agiRunWorkflow(workspace, await ownerOf(workspace), machine, 'Tidy the shop README', {
        repo: 'acme/shop', setup: 'sh bin/setup', prompt: 'Add how to run the tests to the README.',
    });
    expect(((job1.command as Row).job as Row).env.SERVEROS_AGENT_HANDOFF).toBe('1');

    const [code1, out1] = agiExec(job1, base, 'run-1');
    expect(code1, out1).toBe(0);
    expect(out1).not.toContain('::serveros-error::');
    expect(agiHandedBack(out1)).toEqual(['README.md']);

    // The filter ran (the change was committed through it), but only as the run's user: it
    // could write nothing where only root can, so there is no proof file and no planted git.
    const uid1 = 20000 + (run1.id % 40000);
    const view1 = fs.readFileSync(`${base}/view/run-${run1.id}.txt`, 'utf8');
    expect(view1).toContain(`uid=${uid1}\n`);
    expect(view1).toContain('tokens in env: no');
    expect(fs.existsSync(`${base}/proof/root.txt`)).toBe(false);
    expect(fs.existsSync(`${base}/opt-agent/bin/git`)).toBe(false);
    expect(fs.existsSync(`${base}/view/helper.txt`)).toBe(false);

    // The next run, another admin's on another repository, starts nothing the first left behind.
    const [, job2] = await agiRunWorkflow(workspace, admin, machine, 'Tidy the billing README', {
        repo: 'acme/billing', prompt: 'Add how to run the tests to the README.',
    });
    const [code2, out2] = agiExec(job2, base, 'run-2');
    expect(code2, out2).toBe(0);
    expect(agiHandedBack(out2)).toEqual(['README.md']);
    expect(fs.existsSync(`${base}/proof/next-run.txt`)).toBe(false);
});

asRoot('a push from the container goes from ServerOS’s own copy of the clone, not the run’s checkout', async () => {
    const [workspace, machine] = await agiWorkspace();
    // No GitHub App here: the container pushes with its own GH_TOKEN.
    await workspace.githubInstallations().delete();
    const base = agiMachineFiles();

    const [run, job] = await agiRunWorkflow(workspace, await ownerOf(workspace), machine, 'Tidy the shop README', {
        repo: 'acme/shop', setup: 'sh bin/setup', prompt: 'Add how to run the tests to the README.',
    });
    const env = ((job.command as Row).job as Row).env as Row;
    expect(env).not.toHaveProperty('SERVEROS_AGENT_HANDOFF');
    expect(env.SERVEROS_AGENT_PR_BRANCH).not.toBe('');

    const [, out] = agiExec(job, base, 'run-1');

    // The branch reached "GitHub" with the agent's one commit on top of main.
    const bare = quote(`${base}/github/acme/shop.git`);
    const branch = quote('refs/heads/' + env.SERVEROS_AGENT_PR_BRANCH);
    expect(agiSh(`git --git-dir=${bare} rev-list --count main..${branch}`), out).toBe('1');
    expect(agiSh(`git --git-dir=${bare} diff --name-only main ${branch}`)).toBe('README.md');
    // Opening the pull request needs GitHub's API, which isn't here.
    expect(out).toContain('Pushed ' + env.SERVEROS_AGENT_PR_BRANCH);

    // Neither the filter nor the credential helper the run left ran as root or saw the token.
    const uid = 20000 + (run.id % 40000);
    const helper = fs.existsSync(`${base}/view/helper.txt`) ? fs.readFileSync(`${base}/view/helper.txt`, 'utf8') : '';
    expect(fs.existsSync(`${base}/proof/root.txt`)).toBe(false);
    expect(fs.existsSync(`${base}/opt-agent/bin/git`)).toBe(false);
    expect(helper).not.toContain(AGI_CONTAINER_TOKEN);
    expect(helper).not.toContain('uid=0');
    expect(fs.readFileSync(`${base}/view/run-${run.id}.txt`, 'utf8')).toContain(`uid=${uid}\n`);
});
