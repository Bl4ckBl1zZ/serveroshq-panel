/**
 * App\Support\Projects\AppSettings (app/Support/Projects/AppSettings.php): an app's settings by
 * name (never their values), and changing them, which deploys the app again on the commit
 * that's live. Settings a project's connection manages say what they connect to.
 */
import { app } from '@/server/laravel/container';
import { ValidationException } from '@/server/laravel/validation';
import { Deploys } from '@/server/mcp/tools/Deploy/Deploys';
import { DaemonJob } from '@/server/models/DaemonJob';
import { DeploySource } from '@/server/models/DeploySource';
import type { Machine } from '@/server/models/Machine';
import { ProjectLink } from '@/server/models/ProjectLink';
import { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { AppEdits } from '@/server/support/Deploys/AppEdits';
import { BuildSettings } from '@/server/support/Deploys/BuildSettings';
import { isRecord } from '@/server/support/Deploys/php';
import { Placement } from './Placement';

type Bag = Record<string, unknown>;

export interface AppSettingNames {
    names: { name: string; from: string | null; build: boolean }[];
    deployed: boolean;
}

export class AppSettings {
    static readonly KEY = 'App\\Support\\Projects\\AppSettings';

    constructor(private readonly queue: DaemonJobQueue) {}

    static make(): AppSettings {
        return app.make<AppSettings>(AppSettings.KEY, () => new AppSettings(DaemonJobQueue.make()));
    }

    async read(node: ProjectNode): Promise<AppSettingNames> {
        return this.readApp(await node.related<Machine>('machine'), String(node.name));
    }

    async readApp(machine: Machine, name: string): Promise<AppSettingNames> {
        const spec = await AppSettings.specOf(machine, name);
        const flags = spec === null ? {} : BuildSettings.flagsOf(spec);
        const from = await this.managed(machine, name);

        const names = Object.keys(flags).sort(phpSort);

        return {
            names: names.map((key) => ({ name: key, from: from[key] ?? null, build: flags[key].build })),
            deployed: spec !== null,
        };
    }

    async write(node: ProjectNode, set: Record<string, string>, remove: string[], user: User): Promise<string[]> {
        return this.writeApp(await node.related<Machine>('machine'), String(node.name), set, remove, user);
    }

    /**
     * Changes settings by name and deploys the app again with them, on the commit that's live.
     * A setting a frontend build bakes in (NEXT_PUBLIC_ and the like) reaches the new build too.
     */
    async writeApp(machine: Machine, name: string, set: Record<string, string>, remove: string[], user: User): Promise<string[]> {
        const fail = (message: string): never => {
            throw ValidationException.withMessages({ settings: [message] });
        };

        const last = await AppSettings.lastDeploy(machine, name);
        const spec = await AppSettings.specOf(machine, name);
        if (spec === null || last === null || !last.isRetryable()) fail(`${name} has no deploy to change yet.`);
        const repo = String(spec!.repo ?? '');
        if (Deploys.fromUpload(repo) && !((await DeploySource.fromRepoUrl(repo))?.usable() ?? false)) {
            fail(`The code uploaded for ${name}’s live version has been cleared. Upload it again first.`);
        }

        let edit: { spec: Bag; changed: string[] };
        try {
            edit = await AppEdits.env(machine, name, spec!, set, remove);
        } catch (e) {
            if (!(e instanceof ValidationException)) throw e;
            return fail(String(Object.values(e.errors).flat()[0] ?? ''));
        }
        if (edit.changed.length === 0) return [];
        const reason = await this.queue.unavailable(machine, 'deploy');
        if (reason !== null) fail(reason);
        try {
            await this.queue.deploy(machine, user, edit.spec);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            fail(e.message);
        }

        return edit.changed;
    }

    /** The spec an app's settings are read from and written to: its latest deploy as an app (failed or not), or a stack's latest deploy. */
    private static async specOf(machine: Machine, name: string): Promise<Bag | null> {
        const spec = await AppDeploys.spec(machine, name);
        if (spec !== null) return spec;
        const last = await AppSettings.lastDeploy(machine, name);
        if (last === null || last.command === null || last.command === undefined) return null;
        const job = (last.command as Bag).job;

        return isRecord(job) ? job : {};
    }

    static async lastDeploy(machine: Machine, name: string): Promise<DaemonJob | null> {
        return (
            (await Placement.latestDeploy(machine, name)) ??
            (await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', name).latest().first())
        );
    }

    /** Settings a connection in a project manages, by name: what each one connects the app to. */
    static managedNames(machine: Machine, name: string): Promise<Record<string, string>> {
        return AppSettings.make().managed(machine, name);
    }

    private async managed(machine: Machine, name: string): Promise<Record<string, string>> {
        const apps = await ProjectNode.query().where('machine_id', machine.id).where('name', name).where('kind', 'app').pluck<number>('id');
        const from: Record<string, string> = {};
        if (apps.length === 0) return from;
        for (const link of await ProjectLink.query().whereIn('app_node_id', apps).where('state', 'applied').with('resource').get()) {
            const resource = link.getRelation<ProjectNode | null>('resource');
            for (const env of link.env ?? []) from[String(env)] = String(resource?.name ?? '');
        }

        return from;
    }
}

/** PHP sort() of string keys (numeric strings compare as numbers). */
function phpSort(a: string, b: string): number {
    const numeric = /^-?\d+(\.\d+)?$/;
    if (numeric.test(a) && numeric.test(b)) return Number(a) - Number(b);

    return a < b ? -1 : a > b ? 1 : 0;
}
