/**
 * App\Actions\Machines\MoveMachines (app/Actions/Machines/MoveMachines.php): moves machines
 * into another workspace with their monitors and backup destinations. Projects, tags and
 * app copies stay with the workspace they leave.
 *
 *   const notes = await new MoveMachines().move(machines, to, by);   // notes for the toast
 *
 * The project network and backup receivers are resolved from the container (their owners'
 * ports, or a test's fake). Their failures are reported like PHP's, except NotPortedError,
 * which is let through.
 */
import { transaction, afterCommit } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { report } from '@/server/log';
import { Activity } from '@/server/models/Activity';
import { AgentFix } from '@/server/models/AgentFix';
import { AppElasticNode } from '@/server/models/AppElasticNode';
import { AppLoadBalancer } from '@/server/models/AppLoadBalancer';
import { BackupDestination } from '@/server/models/BackupDestination';
import { NotPortedError } from '@/server/models/hooks/notPorted';
import { Machine } from '@/server/models/Machine';
import { MaintenanceWindow } from '@/server/models/MaintenanceWindow';
import { Monitor } from '@/server/models/Monitor';
import { PackageRolloutMachine } from '@/server/models/PackageRolloutMachine';
import { Project } from '@/server/models/Project';
import { ProjectLink } from '@/server/models/ProjectLink';
import { ProjectMachine } from '@/server/models/ProjectMachine';
import { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { BackupReceivers } from '@/server/support/Backups/BackupReceivers';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppNodes } from '@/server/support/Deploys/AppNodes';
import { MachineMoves } from '@/server/support/Machines/MachineMoves';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { ProjectNetwork } from '@/server/support/Projects/ProjectNetwork';

function rethrowNotPorted(e: unknown): void {
    if (e instanceof NotPortedError) throw e;
    report(e);
}

export class MoveMachines {
    static readonly phpClass = 'App\\Actions\\Machines\\MoveMachines';

    private get network(): ProjectNetwork {
        return app.make<ProjectNetwork>('App\\Support\\Projects\\ProjectNetwork', () => new ProjectNetwork());
    }

    private get receivers(): BackupReceivers {
        return app.make<BackupReceivers>(BackupReceivers.phpClass, () => new BackupReceivers());
    }

    private get nodes(): AppNodes {
        return app.make<AppNodes>('App\\Support\\Deploys\\AppNodes', () => new AppNodes());
    }

    /** app(MoveMachines::class). */
    static make(): MoveMachines {
        return app.make<MoveMachines>(MoveMachines.phpClass, () => new MoveMachines());
    }

    async move(machines: Machine[], to: Workspace, by: User | null = null): Promise<string[]> {
        let notes: string[] = [];
        const networks: [Machine, string][] = [];
        let projects: number[] = [];
        const rotate = new Set<number>();

        await transaction(async () => {
            const movingIds = machines.map((machine) => machine.id);
            // A move of apps between machines stays with the workspace it was
            // started in. The rows are locked first, as starting a move locks
            // them, so one can't start while this checks.
            await Machine.query().whereKey(movingIds).orderBy('id').lockForUpdate().get();
            for (const machine of machines) {
                const moving = await MachineMoves.blocksWorkspaceMove(machine);
                if (moving !== null) throw ValidationException.withMessages({ machines: moving });
            }
            const copies = new Map<number, number>();
            notes = await this.moveReceivers(to, movingIds, rotate);

            for (const machine of machines) {
                const from = (await machine.related<Workspace>('workspace'))!;

                if (machine.backup_destination_id != null) {
                    notes = [...notes, ...(await this.bringDestination(machine, to, movingIds, copies, rotate))];
                }

                await Monitor.query().where('machine_id', machine.id).update({ workspace_id: to.id });

                // App copies never cross workspaces: its apps' copies on machines it leaves
                // stop, and so do other apps' copies on it. Their jobs go to the machines
                // once the move is committed.
                await DaemonJobQueue.afterCommit(async () => this.nodes.machineLeaving(machine, by ?? (await from.related<User>('owner'))));
                const left = await this.leaveProjects(machine);
                if (left.size > 0) {
                    notes.push(`${machine.name} left its projects in ${from.name}, as projects stay with their workspace.`);
                    projects = [...projects, ...left.keys()];
                    for (const uid of left.values()) networks.push([machine, uid]);
                }
                await this.settleWork(machine);

                await machine.forceFill({ workspace_id: to.id, machine_policy_id: null }).save();
                // Tags belong to the workspace it leaves.
                await machine.tags().detach();

                await this.dropFromFleetPage(from, machine.id);

                await Activity.record(from, 'machine.move_out', machine.name, null, null, { to: to.name });
                await Activity.record(to, 'machine.move_in', machine.name, machine, null, { from: from.name });
            }
        });
        await MachinePolicies.push(machines);

        if (by !== null && projects.length > 0) {
            await afterCommit(() => this.resyncNetworks(networks, [...new Set(projects)], by));
        }
        const keyedBy = by ?? (await to.related<User>('owner'));
        if (rotate.size > 0 && keyedBy !== null) {
            await afterCommit(() => this.rotateKeys([...rotate], keyedBy));
        }

        return notes;
    }

    /** project id => uid of each project the machine was in. */
    private async leaveProjects(machine: Machine): Promise<Map<number, string>> {
        const nodeIds = (await ProjectNode.query().where('machine_id', machine.id).pluck<number>('id')) as number[];
        const fromNodes = nodeIds.length === 0 ? [] : ((await ProjectNode.query().whereIn('id', nodeIds).pluck<number>('project_id')) as number[]);
        const fromMachines = (await ProjectMachine.query().where('machine_id', machine.id).pluck<number>('project_id')) as number[];
        const projectIds = [...new Set([...fromNodes, ...fromMachines])];
        if (projectIds.length === 0) return new Map();

        if (nodeIds.length > 0) {
            await ProjectLink.query().whereIn('app_node_id', nodeIds).orWhereIn('resource_node_id', nodeIds).delete();
            await ProjectNode.query().whereIn('origin_id', nodeIds).update({ origin_id: null });
            await ProjectNode.query().whereIn('id', nodeIds).delete();
        }
        await ProjectMachine.query().where('machine_id', machine.id).delete();

        const uids = (await Project.query().whereIn('id', projectIds).pluck<string>('uid', 'id')) as unknown as Record<string, string>;
        return new Map(Object.entries(uids).map(([id, uid]) => [Number(id), uid]));
    }

    private async settleWork(machine: Machine): Promise<void> {
        const moved = 'The machine moved to another workspace.';

        await AgentFix.query()
            .where('machine_id', machine.id)
            .whereNotIn('state', [...AgentFix.FINISHED])
            .update({ state: 'error', error: moved, finished_at: now() });
        await PackageRolloutMachine.query()
            .where('machine_id', machine.id)
            .whereNotIn('state', [...PackageRolloutMachine.FINISHED])
            .update({ state: 'skipped', outcome: moved, finished_at: now() });
        await MaintenanceWindow.query()
            .where('machine_id', machine.id)
            .whereIn('state', ['scheduled', 'active'])
            .update({ state: 'cancelled', phase: null, outcome: moved, finished_at: now() });

        // What its apps pay for at cloud providers was made with the accounts of the workspace
        // it leaves, and is taken down from there, never forgotten: load balancers are marked
        // for removal and its apps' cloud workers for deletion, both kept without the machine
        // (as when it's deleted) for apps:cloud-cleanup to finish.
        for (const row of await AppLoadBalancer.query().where('machine_id', machine.id).get()) {
            await row.forceFill({
                machine_id: null,
                workspace_id: row.workspace_id ?? machine.workspace_id,
                state: AppLoadBalancer.REMOVING,
                error: moved,
            }).save();
        }
        await AppElasticNode.query()
            .where('machine_id', machine.id)
            .whereIn('state', [...AppElasticNode.ACTIVE])
            .update({ machine_id: null, state: AppElasticNode.CLEANUP_PENDING, error: moved });
        await AppElasticNode.query().where('machine_id', machine.id).update({ machine_id: null });
        // A worker that moves is someone else's server now: it's only let go.
        await AppElasticNode.query()
            .where('node_machine_id', machine.id)
            .whereNotIn('state', [AppElasticNode.TERMINATED])
            .update({ state: AppElasticNode.TERMINATED, node_machine_id: null, error: moved, terminated_at: now() });
    }

    private async resyncNetworks(networks: [Machine, string][], projectIds: number[], by: User): Promise<void> {
        try {
            for (const [machine, uid] of networks) {
                await this.network.release((await machine.fresh()) ?? machine, uid, by);
            }
            for (const project of (await Project.query().whereIn('id', projectIds).get()) as Project[]) {
                await this.network.sync(project, by);
            }
        } catch (e) {
            rethrowNotPorted(e);
        }
    }

    /**
     * A machine that takes other machines' backups brings its destinations with it, so only
     * machines in its own workspace ever send to it. Ones left behind stop backing up there,
     * and the key they had is replaced.
     */
    private async moveReceivers(to: Workspace, movingIds: number[], rotate: Set<number>): Promise<string[]> {
        const notes: string[] = [];
        if (movingIds.length === 0) return notes;
        const destinations = (await BackupDestination.query()
            .with('machine')
            .where('type', 'machine')
            .whereIn('machine_id', movingIds)
            .where('workspace_id', '!=', to.id)
            .get()) as BackupDestination[];

        for (const destination of destinations) {
            const stayers = (await Machine.query().where('backup_destination_id', destination.id).whereNotIn('id', movingIds).get()) as Machine[];
            const receiver = await destination.related<Machine | null>('machine');
            for (const stayer of stayers) {
                await stayer.forceFill({ backup_destination_id: null }).save();
                notes.push(`${stayer.name}: its backups went to ${receiver?.name ?? ''}, which moved, so they're off until you pick a destination.`);
            }
            if (stayers.length > 0) rotate.add(destination.id);
            await destination.forceFill({ workspace_id: to.id }).save();
        }

        return notes;
    }

    private async rotateKeys(destinationIds: number[], by: User): Promise<void> {
        for (const destination of (await BackupDestination.query().whereKey(destinationIds).get()) as BackupDestination[]) {
            try {
                await this.receivers.setUp(destination, by);
            } catch (e) {
                rethrowNotPorted(e);
            }
        }
    }

    private async bringDestination(machine: Machine, to: Workspace, movingIds: number[], copies: Map<number, number>, rotate: Set<number>): Promise<string[]> {
        const destination = (await BackupDestination.query().find(machine.backup_destination_id)) as BackupDestination | null;
        if (destination === null || destination.workspace_id === to.id) return [];

        if (destination.machine_id != null && !movingIds.includes(destination.machine_id)) {
            await machine.forceFill({ backup_destination_id: null }).save();
            if (destination.type === 'machine') rotate.add(destination.id);

            return [`${machine.name}: its backups went to a machine that stayed behind, so they're off until you pick a destination.`];
        }

        const sharedWithStayers = await Machine.query().where('backup_destination_id', destination.id).whereNotIn('id', movingIds).exists();

        if (!sharedWithStayers) {
            await destination.forceFill({ workspace_id: to.id }).save();

            return [];
        }

        if (!copies.has(destination.id)) {
            const copy = destination.replicate();
            await copy.forceFill({ workspace_id: to.id }).save();
            copies.set(destination.id, copy.id);
        }
        const copyId = copies.get(destination.id)!;

        await machine.forceFill({ backup_destination_id: copyId }).save();
        await machine.backups().where('backup_destination_id', destination.id).update({ backup_destination_id: copyId });

        return [];
    }

    private async dropFromFleetPage(from: Workspace, machineId: number): Promise<void> {
        const page = (await WorkspaceStatusPage.query().where('workspace_id', from.id).first()) as WorkspaceStatusPage | null;
        if (page === null || !Array.isArray(page.machines)) return;

        await page.forceFill({ machines: (page.machines as number[]).filter((id) => id !== machineId) }).save();
    }
}

/** app(MoveMachines::class). */
export function moveMachines(): MoveMachines {
    return MoveMachines.make();
}
