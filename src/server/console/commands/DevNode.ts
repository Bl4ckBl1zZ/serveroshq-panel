/**
 * app/Console/Dev/DevNode.php: `dev:node` (dev only). Starts, opens, lists or removes fresh
 * local test servers (systemd + Docker in a container), and can connect one straight away.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import net from 'node:net';
import { Command, type CommandContext } from '@/server/console/Command';
import { escapeshellarg } from '@/server/actions/Machines/CreateJoinCommand';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { basePath } from '@/server/laravel/paths';
import { blank } from '@/server/laravel/validation/support';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { Machine } from '@/server/models/Machine';
import { Workspace } from '@/server/models/Workspace';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { copyHerdCa } from './DevDaemon';

export const signature = `dev:node
        {action=up : up, shell, proxy, down or list}
        {name=test-node : The server is the container serveros-<name>, with that hostname}
        {--connect : Connect it to a workspace straight away instead of through the panel}
        {--workspace= : With --connect, the slug of the workspace to connect it to}`;

export const description = 'Start, open, list or remove fresh local test servers';

const IMAGE = 'serveros-test-node';

const NOT_NODES = ['serveros-gateway-local', 'serveros-daemon-test'];

function run(command: string[], options: { cwd?: string } = {}): { ok: boolean; output: string; errorOutput: string } {
    const result = spawnSync(command[0], command.slice(1), { encoding: 'utf8', cwd: options.cwd, maxBuffer: 1 << 30 });
    return { ok: result.status === 0, output: result.stdout ?? '', errorOutput: result.stderr ?? '' };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class DevNode {
    constructor(private readonly cmd: CommandContext) {}

    async up(): Promise<void> {
        const name = this.nodeName();
        const container = `serveros-${name}`;

        this.docker(['info'], 'Docker is not running. Start Docker Desktop and try again.');
        if (run(['docker', 'container', 'inspect', container]).ok) {
            throw new RuntimeException(`${container} already exists. Remove it with \`npm run artisan -- dev:node down ${name}\`.`);
        }
        if (run(['docker', 'ps', '-q', '--filter', 'name=^serveros-gateway-local$']).output.trim() === '') {
            throw new RuntimeException('The local gateway is not running, so the server could not connect. Run `npm run artisan -- dev:daemon` first.');
        }

        copyHerdCa();
        this.cmd.components.info('Building the test server image.');
        this.stream(['docker', 'build', '-q', '-t', IMAGE, 'docker/test-node'], 'The image build failed.');

        const proxyPort = config<unknown>('daemon.local_node_port');
        const publish = !blank(proxyPort) && !(await portInUse(Math.trunc(Number(proxyPort))));

        this.cmd.components.info(`Starting ${container}.`);
        this.docker(
            [
                'run', '-d', '--name', container, '--hostname', container,
                '--privileged', '--cgroupns=private',
                '-v', '/sys/fs/cgroup:/sys/fs/cgroup:rw',
                '-v', `${container}-docker:/var/lib/docker`,
                ...(publish ? ['-p', `${String(proxyPort)}:80`] : []),
                IMAGE,
            ],
            `Could not start ${container}.`,
        );

        await waitFor('systemd to boot', 60, async () => ['running', 'degraded'].includes(run(['docker', 'exec', container, 'systemctl', 'is-system-running']).output.trim()));

        if (this.cmd.option('connect')) {
            await this.connect(container);
            if (publish) this.proxy();
            return;
        }

        this.cmd.components.info(`${container} is running: a fresh Ubuntu 24.04 server with systemd and Docker.`);
        this.cmd.line('  1. In ServerOS, open Machines and click Connect Server.');
        this.cmd.line(`  2. Run \`npm run artisan -- dev:node shell ${name}\` and paste the install command there.`);
        if (publish) {
            this.cmd.line(`  To open its services from this Mac, run \`npm run artisan -- dev:node proxy ${name}\`; they then load at http://<port>.localhost:${String(proxyPort)}.`);
        } else if (!blank(proxyPort)) {
            this.cmd.line(`  Port ${String(proxyPort)} is taken by another test server, so this one can't have local service links.`);
        }
    }

    private async connect(container: string): Promise<void> {
        const workspace = await this.workspace();
        const token = randomBytes(32).toString('hex');
        const enrolment = await DaemonEnrolment.query().create({
            workspace_id: workspace.id,
            token_hash: createHash('sha256').update(token).digest('hex'),
            expires_at: now().addMinutes(15),
        });

        this.cmd.components.info('Installing the daemon.');
        const install = `set -o pipefail; curl -fsSL ${escapeshellarg(String(config('daemon.install_url') ?? ''))} | bash -s -- --token=${escapeshellarg(token)} --panel=${escapeshellarg(String(config('daemon.panel_url') ?? ''))} --releases=${escapeshellarg(String(config('daemon.releases_url') ?? ''))}`;
        this.stream(['docker', 'exec', container, 'bash', '-lc', install], 'The daemon install failed.');

        await waitFor('the server to connect', 60, async () => (await enrolment.refresh()).machine_id != null);
        this.cmd.components.info(`Connected to ${workspace.name}: ${workspace.url()}/machines`);
    }

    shell(): void {
        const container = this.runningContainer();
        spawnSync('docker', ['exec', '-it', container, 'bash', '-l'], { stdio: 'inherit' });
    }

    proxy(): void {
        const container = this.runningContainer();
        const proxyPort = config<unknown>('daemon.local_node_port');
        if (blank(proxyPort) || run(['docker', 'port', container, '80']).output.trim() === '') {
            throw new RuntimeException(`${container} doesn't publish port 80, so its services can't be reached from this Mac.`);
        }

        this.cmd.components.info('Installing the local proxy.');
        this.stream([basePath('docker/daemon-local/local-proxy.sh'), container], 'The local proxy install failed.');
        this.cmd.line(`  Services on it open at http://<port>.localhost:${String(proxyPort)} from this Mac.`);
    }

    async down(): Promise<void> {
        const container = `serveros-${this.nodeName()}`;
        if (!run(['docker', 'container', 'inspect', container]).ok) {
            throw new RuntimeException(`There is no ${container} container.`);
        }

        const machine = await this.machine(container);
        const workspace = machine === null ? null : await Workspace.query().whereKey(machine.workspace_id).value('name');
        if (machine !== null) {
            await DaemonEnrolment.query().where('machine_id', machine.id).delete();
            await machine.delete();
        }

        this.docker(['rm', '-f', '-v', container], `Could not remove ${container}.`);
        run(['docker', 'volume', 'rm', `${container}-docker`]);
        this.cmd.components.info(machine === null ? `Removed ${container}. It wasn't connected to a workspace.` : `Removed ${container} and its machine in ${String(workspace)}.`);
    }

    async list(): Promise<void> {
        const result = run(['docker', 'ps', '-a', '--filter', 'name=^serveros-', '--format', '{{.Names}}|{{.Status}}']);
        const rows: string[][] = [];
        for (const line of result.output.trim().split('\n').filter((l) => l !== '')) {
            const [container = '', status = ''] = line.split('|');
            if (NOT_NODES.includes(container)) continue;
            const workspaceId = (await this.machine(container))?.workspace_id ?? null;
            const slug = workspaceId === null ? null : await Workspace.query().whereKey(workspaceId).value('slug');
            rows.push([container, status, (slug as string | null) ?? 'not connected']);
        }

        if (rows.length === 0) {
            this.cmd.components.info('No test servers. Start one with `npm run artisan -- dev:node`.');
            return;
        }

        this.cmd.table(['Container', 'Status', 'Workspace'], rows);
    }

    private async machine(container: string): Promise<Machine | null> {
        const read = run(['docker', 'exec', container, 'cat', '/etc/serveros/daemon.toml']);
        const match = read.ok ? /^id\s*=\s*"([0-9a-f-]{36})"/m.exec(read.output) : null;
        if (match === null) return null;

        return Machine.query().where('uid', match[1]).first();
    }

    private runningContainer(): string {
        const container = `serveros-${this.nodeName()}`;
        if (run(['docker', 'ps', '-q', '--filter', `name=^${container}$`]).output.trim() === '') {
            throw new RuntimeException(`${container} isn't running. Start one with \`npm run artisan -- dev:node up ${String(this.cmd.argument('name'))}\`.`);
        }

        return container;
    }

    private nodeName(): string {
        const name = String(this.cmd.argument('name') ?? '');
        if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(name)) {
            throw new RuntimeException('Use lowercase letters, numbers and dashes for the name.');
        }

        return name;
    }

    private async workspace(): Promise<Workspace> {
        const slug = this.cmd.option('workspace');
        if (!blank(slug)) {
            const found = await Workspace.query().where('slug', String(slug)).first();
            if (found === null) throw new RuntimeException(`No workspace with the slug ${String(slug)}.`);
            return found;
        }

        const workspaces = await Workspace.query().orderBy('name').get();
        if (workspaces.length === 0) throw new RuntimeException('There are no workspaces yet. Register in the panel first.');
        if (workspaces.length === 1) return Workspace.query().firstOrFail();
        const picked = await this.cmd.choice('Which workspace should it join?', workspaces.map((w) => w.slug));

        return Workspace.query().where('slug', String(picked)).firstOrFail();
    }

    private docker(command: string[], error: string): void {
        const result = run(['docker', ...command]);
        if (!result.ok) throw new RuntimeException(`${error} ${result.errorOutput.trim()}`);
    }

    private stream(command: string[], error: string): void {
        const result = spawnSync(command[0], command.slice(1), { cwd: basePath(), encoding: 'utf8', maxBuffer: 1 << 30 });
        this.cmd.output.write(`${result.stdout ?? ''}${result.stderr ?? ''}`);
        if (result.status !== 0) throw new RuntimeException(error);
    }
}

async function waitFor(what: string, seconds: number, check: () => Promise<boolean>): Promise<void> {
    const deadline = Date.now() + seconds * 1000;
    while (!(await check())) {
        if (Date.now() >= deadline) throw new RuntimeException(`Timed out waiting for ${what}.`);
        await sleep(500);
    }
}

function portInUse(port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = net.connect({ host: '127.0.0.1', port, timeout: 500 });
        socket.once('connect', () => {
            socket.destroy();
            resolve(true);
        });
        socket.once('timeout', () => {
            socket.destroy();
            resolve(false);
        });
        socket.once('error', () => resolve(false));
    });
}

export async function handle(cmd: CommandContext): Promise<number> {
    const node = new DevNode(cmd);
    try {
        switch (cmd.argument('action')) {
            case 'up':
                await node.up();
                break;
            case 'shell':
                node.shell();
                break;
            case 'proxy':
                node.proxy();
                break;
            case 'down':
                await node.down();
                break;
            case 'list':
                await node.list();
                break;
            default:
                throw new RuntimeException('Use up, shell, proxy, down or list.');
        }
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        cmd.error(e.message);
        return Command.FAILURE;
    }

    return Command.SUCCESS;
}
