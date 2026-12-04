/** App\Mcp\Tools\Deploy\ListDeploys (list_deploys). */
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { filled } from '@/server/support/Deploys/php';
import type { McpContext } from '../../McpContext';
import { ToolError } from '../../ToolError';
import { DeployTool } from './DeployTool';
import { Deploys } from './Deploys';

export class ListDeploys extends DeployTool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\ListDeploys';
    protected readonly toolName = 'list_deploys';

    private static readonly STATES = ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'timed_out', 'refused'];

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            machine: ['sometimes', 'nullable', Deploys.reference()],
            app: ['sometimes', 'nullable', 'string', 'max:300'],
            state: ['sometimes', 'nullable', 'string', 'in:' + [...ListDeploys.STATES, 'active'].join(',')],
            limit: ['sometimes', 'integer', 'min:1', 'max:100'],
            before: ['sometimes', 'nullable', 'string', 'max:64'],
        } as never);

        const machine = filled(data.machine ?? null) ? await context.machine(data.machine) : null;
        if (filled(data.app ?? null) && machine === null) throw new ToolError('Say which machine the app is on: app names are per machine.');
        const app = machine !== null && filled(data.app ?? null) ? await Deploys.appName(context, machine, data.app) : null;

        const machines: Machine[] = machine !== null ? [machine] : ((await context.workspace.machines().get()) as Machine[]);
        const state = (data.state ?? null) as string | null;
        const scoped = () => {
            const query = DaemonJob.query().whereIn('machine_id', machines.map((m) => m.id)).where('kind', 'deploy');
            if (app !== null) query.where('service', app);
            if (state === 'active') query.whereIn('state', ['queued', 'running']);
            if (state !== null && ListDeploys.STATES.includes(state)) query.where('state', state);
            return query;
        };

        const query = scoped();
        if (filled(data.before ?? null)) {
            const cursor = await scoped().where('id', String(data.before)).first();
            if (cursor === null) throw new ToolError('before must be the id of a deploy from the previous page.');
            // The stored value, as PHP binds it: a Carbon here would lose the column's fraction of a second.
            const at = cursor.getRawAttribute('created_at') as string;
            query.where((q) => q.where('created_at', '<', at).orWhere((r) => r.where('created_at', at).where('id', '<', cursor.id)));
        }

        const limit = Math.trunc(Number(data.limit ?? 20));
        let jobs = await query.with('user').orderByDesc('created_at').orderByDesc('id').limit(limit + 1).get();
        const more = jobs.length > limit;
        jobs = jobs.slice(0, limit);

        const byId = new Map(machines.map((m) => [m.id, m]));
        for (const job of jobs) job.setRelation('machine', byId.get(job.machine_id) ?? null);
        const live = await ListDeploys.liveIds(jobs);

        return {
            deploys: await Promise.all(jobs.map((job) => Deploys.present(job, context, live[job.machine_id] ?? {}))),
            more,
            nextBefore: more ? (jobs[jobs.length - 1]?.id ?? null) : null,
        };
    }

    static async liveIds(jobs: DaemonJob[]): Promise<Record<number, Record<string, string>>> {
        const live: Record<number, Record<string, string>> = {};
        const seen = new Set<string>();
        for (const job of jobs) {
            const key = `${job.machine_id}/${job.service}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const machine = job.getRelation('machine') as Machine | null;
            if (typeof job.service !== 'string' || machine === null) continue;
            const deploy = await Deploys.lastDeploy(machine, job.service);
            if (deploy !== null) (live[job.machine_id] ??= {})[job.service] = deploy.id;
        }

        return live;
    }
}
