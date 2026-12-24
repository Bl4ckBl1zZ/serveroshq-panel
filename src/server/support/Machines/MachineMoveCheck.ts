/**
 * App\Support\Machines\MachineMoveCheck (app/Support/Machines/MachineMoveCheck.php).
 *
 * What moving a machine's apps onto another machine would take, checked
 * before anything is touched: what stops it, and what to know first. And
 * whether the whole machine can move instead (MachineCloneCheck), which
 * is the move it starts when it can. Read-only; it sends nothing to
 * either machine.
 */
import { __ as say, transChoice } from '@/server/laravel/translator';
import { blank, isNumeric } from '@/server/laravel/validation/support';
import { Deploys } from '@/server/mcp/tools/Deploy/Deploys';
import { DaemonRelease } from '@/server/models/DaemonRelease';
import { DeploySource } from '@/server/models/DeploySource';
import type { Machine } from '@/server/models/Machine';
import { MachineMoveCopy } from '@/server/models/MachineMoveCopy';
import type { Project } from '@/server/models/Project';
import { ProjectNode } from '@/server/models/ProjectNode';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { GitRemote } from '@/server/support/Deploys/GitRemote';
import { Firewall } from '@/server/support/Firewall';
import { Placement } from '@/server/support/Projects/Placement';
import { CloudflareTunnel } from './CloudflareTunnel';
import { MachineCloneCheck, type CloneCheck } from './MachineCloneCheck';
import { MachineFile, specOf, type FileApp } from './MachineFile';
import { MachineMoves } from './MachineMoves';

export type MoveCheck = {
    ready: boolean;
    apps: { name: string; source: string; domains: string[]; data: string[] }[];
    blocking: string[];
    warnings: string[];
    machine: CloneCheck;
    mode: 'machine' | 'apps';
};

export class MachineMoveCheck {
    static readonly phpClass = 'App\\Support\\Machines\\MachineMoveCheck';

    constructor(
        private readonly queue: DaemonJobQueue = DaemonJobQueue.make(),
        private readonly whole: MachineCloneCheck = new MachineCloneCheck(queue),
    ) {}

    /**
     * What a move of only the apps would take (ready, apps, blocking,
     * warnings), what one of the whole machine would (machine), and which
     * of the two a move starts as unless it's told (mode).
     */
    async run(from: Machine, to: Machine): Promise<MoveCheck> {
        const apps = await MachineFile.apps(from);
        const blocking: string[] = [];
        const warnings: string[] = [];

        if (apps.length === 0) {
            blocking.push(say('Nothing on :from was deployed by ServerOS, so there’s nothing to move.', { from: from.name }));
        }
        for (const machine of [from, to]) {
            const reason = await this.queue.unavailableReason(machine, 'deploy');
            if (reason !== null) blocking.push(say(reason[0], reason[1]));
        }

        const docker = to.hasDocker();
        if (docker === false) {
            // A newer daemon installs Docker itself, from the dashboard (DeployRequest::assertDocker).
            blocking.push(
                DaemonJobQueue.canDeployBuild(to)
                    ? say('Docker isn’t installed on :to. Install it from the dashboard first (it takes a few minutes), then check the move again.', { to: to.name })
                    : say('Docker isn’t installed on :to. Run `curl -fsSL https://get.docker.com | sh` on it as root, then check the move again.', { to: to.name }),
            );
        } else if (docker === null) {
            warnings.push(say(':to hasn’t been scanned yet, so ServerOS can’t tell if Docker is installed.', { to: to.name }));
        }

        const taken = await Placement.taken(to);
        const owners = await DeployRequest.domainOwners(to, '');
        const domains: string[] = [];
        const inApps: string[] = [];
        for (const app of apps) {
            blocking.push(...(await MachineMoveCheck.appProblems(app, from, to, taken, owners)));
            if (GitRemote.isSsh(app.repo)) {
                warnings.push(say(':app is fetched with a deploy key. Add :to’s deploy key to its repository before moving it.', { app: app.name, to: to.name }));
            }
            // Data kept any other way wouldn't be copied, and the app would start empty there.
            const unknown = app.data.filter((method) => !(MachineMoveCopy.METHODS as readonly string[]).includes(method));
            if (unknown.length > 0) {
                blocking.push(say(':app keeps data ServerOS can’t copy to another machine yet (:methods), so it can’t be moved.', { app: app.name, methods: unknown.join(', ') }));
            }
            if (app.data.includes('tar')) {
                warnings.push(say(':app keeps files outside its container. They’re copied while it runs, then again once it’s stopped for the switch-over.', { app: app.name }));
            }
            domains.push(...app.domains);
            inApps.push(...app.services);
        }

        for (const copy of await MachineFile.copies(from)) {
            warnings.push(say(':app on :from is a copy of the app on :machine, so it won’t move.', { app: copy.name, from: from.name, machine: copy.machine }));
            inApps.push(...copy.services);
        }

        if (apps.some((app) => app.data.length > 0)) {
            if (!DaemonJobQueue.canReceiveMoves(to)) {
                blocking.push(say(':to’s daemon is too old to receive apps’ data. It updates itself, or run “sudo serverosd update” on it.', { to: to.name }));
            }
            if (blank(to.ip_address)) {
                blocking.push(say('ServerOS doesn’t know :to’s address, so :from can’t send it data.', { to: to.name, from: from.name }));
            }
        }
        const busy = await MachineMoves.busy(from, to);
        if (busy !== null) blocking.push(busy);

        warnings.push(...MachineMoveCheck.capacity(from, to));

        if (to.backup_schedule === 'off' || to.backup_destination_id === null) {
            warnings.push(say('Backups are off on :to. Turn them on there so what you move is backed up.', { to: to.name }));
        }

        // The panel keeps no tunnel token, so the switch-over asks for it.
        const tunnel = CloudflareTunnel.active(from);
        if (tunnel && CloudflareTunnel.supported(to)) {
            warnings.push(
                say('At the switch-over, :from’s Cloudflare Tunnel moves to :to with its token, which you paste then, so the domains need no DNS change.', { from: from.name, to: to.name }),
            );
        } else if (tunnel) {
            blocking.push(say(':to’s daemon can’t run :from’s Cloudflare Tunnel yet. It updates itself, or run “sudo serverosd update” on it.', { to: to.name, from: from.name }));
        }

        const ports = await MachineFile.openedPorts(from);
        if (ports.length > 0) {
            warnings.push(
                Firewall.report(to) !== null
                    ? say('Ports ServerOS opened on :from (:ports) are opened on :to too.', { from: from.name, to: to.name, ports: ports.join(', ') })
                    : say('ServerOS can’t see :to’s firewall, so the ports it opened on :from (:ports) aren’t opened there. Open them yourself.', {
                          from: from.name,
                          to: to.name,
                          ports: ports.join(', '),
                      }),
            );
        }

        if (domains.length > 0) {
            blocking.push(...MachineMoveCheck.proxyProblems(to));
            if (!tunnel) {
                warnings.push(
                    say('Point :domains at :to only when you switch over. Their certificates are issued there once they do.', {
                        domains: domains.slice(0, 5).join(', ') + (domains.length > 5 ? ', …' : ''),
                        to: to.name,
                    }),
                );
            }
        }
        const left = MachineFile.notMoved(from, inApps).length;
        if (left > 0) {
            warnings.push(
                transChoice(
                    ':count service on :from wasn’t deployed by ServerOS and won’t move. The machine file lists it and why.|:count services on :from weren’t deployed by ServerOS and won’t move. The machine file lists them and why.',
                    left,
                    { count: left, from: from.name },
                ),
            );
        }
        const scheduled = (await MachineFile.scheduled(from)).length;
        if (scheduled > 0) {
            warnings.push(
                transChoice(
                    ':count scheduled task on :from won’t move. Set it up on :to yourself.|:count scheduled tasks on :from won’t move. Set them up on :to yourself.',
                    scheduled,
                    { count: scheduled, from: from.name, to: to.name },
                ),
            );
        }

        const machine = await this.whole.run(from, to);

        return {
            ready: blocking.length === 0,
            apps: apps.map((app) => ({ name: app.name, source: app.source, domains: app.domains, data: app.data })),
            blocking: [...new Set(blocking)],
            warnings: [...new Set(warnings)],
            machine,
            mode: machine.ready ? 'machine' : 'apps',
        };
    }

    /** `owners`: the app on the target that serves each domain. */
    private static async appProblems(app: FileApp, from: Machine, to: Machine, taken: { services: string[]; ports: number[] }, owners: Record<string, string>): Promise<string[]> {
        const problems: string[] = [];
        if (taken.services.includes(app.name)) {
            problems.push(say('Something called :app is already on :to.', { app: app.name, to: to.name }));
        }
        // An app's project records, links and private network stay with the
        // source machine, so a moved app would lose what it connects to.
        const node = await ProjectNode.query().where('machine_id', from.id).where('name', app.name).first();
        const project = node === null ? null : await node.related<Project | null>('project');
        if (project !== null) {
            problems.push(
                say(':app is in the project :project. Moves don’t take projects along yet, so its links and private network wouldn’t follow it.', { app: app.name, project: project.name }),
            );
        }
        for (const domain of app.domains) {
            const owner = Object.hasOwn(owners, domain.toLowerCase()) ? owners[domain.toLowerCase()] : null;
            if (owner !== null && owner !== app.name) {
                problems.push(say(':domain, which :app uses, is already the domain of :owner on :to. Move or remove it there first.', { domain, app: app.name, owner, to: to.name }));
            }
        }
        // Code and image deploys get a free host port from the daemon; a Compose file publishes its own.
        if (!blank(app.compose_file) && app.port !== null && taken.ports.includes(app.port)) {
            problems.push(say('Port :port, which :app uses, is already taken on :to.', { port: String(app.port), app: app.name, to: to.name }));
        }
        if (app.source === 'upload') {
            // The file leaves out the upload's address (it carries a token), so ask the deploy.
            // It's the app's last deploy, whose upload prune keeps past its expiry.
            const repo = specOf(await Deploys.lastDeploy(from, app.name))?.repo;
            const upload = await DeploySource.fromRepoUrl(typeof repo === 'string' ? repo : null);
            if (upload === null || !upload.onHand()) {
                problems.push(say('The code uploaded for :app has been cleared. Deploy it again on :from first.', { app: app.name, from: from.name }));
            }
        }

        return problems;
    }

    /** Why the target can't serve domains: what DeployRequest::proxy() would refuse a deploy for. */
    private static proxyProblems(to: Machine): string[] {
        const proxy = to.proxy ?? 'caddy';
        if (proxy === 'none') {
            return DaemonJobQueue.canUseExternalProxy(to)
                ? []
                : [say('The daemon on :to is too old to deploy without a reverse proxy. Update it first with “sudo serverosd update”.', { to: to.name })];
        }

        return [...DeployRequest.portsHeld(to, proxy, proxy)].map(([port, program]) =>
            say(':program is using port :port on :to, which apps with domains need. ServerOS won’t stop it, so free the port first.', { program, port: String(port), to: to.name }),
        );
    }

    private static capacity(from: Machine, to: Machine): string[] {
        const warnings: string[] = [];
        const [a, b] = [(from.daemon_version ?? '').replace(/^v+/, ''), (to.daemon_version ?? '').replace(/^v+/, '')];
        if (a !== '' && b !== '' && DaemonRelease.compare(b, a) < 0) {
            warnings.push(
                say(':to runs an older daemon (:old) than :from (:new). Update it first with “sudo serverosd update”.', { to: to.name, old: `v${b}`, from: from.name, new: `v${a}` }),
            );
        }

        const [archFrom, archTo] = [from.facts?.arch, to.facts?.arch];
        if (typeof archFrom === 'string' && typeof archTo === 'string' && archFrom !== archTo) {
            warnings.push(
                say(':from is :a and :to is :b. Apps built from code are rebuilt there, but ready-made images must have a :b version.', {
                    from: from.name,
                    a: archFrom,
                    to: to.name,
                    b: archTo,
                }),
            );
        }

        const memory = to.facts?.memory_bytes;
        if (isNumeric(memory) && from.memory_used_mb !== null && from.memory_used_mb * 1024 * 1024 > Math.trunc(Number(memory)) - (to.memory_used_mb ?? 0) * 1024 * 1024) {
            warnings.push(say(':to has less free memory than :from uses now.', { to: to.name, from: from.name }));
        }

        const root = (machine: Machine) => (machine.disks ?? []).find((disk) => disk.mount === '/');
        const [source, target] = [root(from), root(to)];
        if (source !== undefined && target !== undefined && source.used > target.total - target.used) {
            warnings.push(say(':to has less free disk than :from uses now.', { to: to.name, from: from.name }));
        }

        return warnings;
    }
}
