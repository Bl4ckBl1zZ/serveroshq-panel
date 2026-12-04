/** App\Mcp\Tools\Service\ListJobs (list_jobs). */
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { McpContext } from '../../McpContext';
import { ToolError } from '../../ToolError';
import { ServiceTool } from './ServiceTool';
import { ServiceView } from './ServiceView';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

const STATES = ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'timed_out', 'refused', 'active', 'finished'];

const phpTrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

export class ListJobs extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\ListJobs';
    protected readonly toolName = 'list_jobs';

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, {
            machine: ['sometimes', ServiceWork.reference()],
            service: ['sometimes', ServiceWork.reference()],
            kind: ['sometimes', 'string', 'max:40', 'regex:/^[a-z_]+$/'],
            state: ['sometimes', 'string', `in:${STATES.join(',')}`],
            limit: ['sometimes', 'integer', 'min:1', 'max:100'],
            offset: ['sometimes', 'integer', 'min:0'],
        } as never, { 'kind.regex': 'The kind is a word like deploy or service_action.' });

        const machine = data.machine !== undefined ? await context.machine(data.machine) : null;
        const query = DaemonJob.query()
            .with('machine', 'user')
            .whereIn('machine_id', machine !== null ? [machine.id] : await context.workspace.machines().pluck<number>('id'));
        if (data.service !== undefined) query.whereIn('service', await this.serviceNames(context, machine, String(data.service)));
        if (data.kind !== undefined) {
            query.where('kind', data.kind);
        } else {
            query.whereNotIn('kind', ['discover', 'database_query']);
        }
        const state = data.state ?? null;
        if (state === 'active') {
            query.whereIn('state', ['queued', 'running']);
        } else if (state === 'finished') {
            query.whereIn('state', McpContext.FINISHED);
        } else if (state !== null) {
            query.where('state', state);
        }

        const total = await query.clone().count();
        const limit = data.limit === undefined ? 20 : Math.trunc(Number(data.limit));
        const offset = data.offset === undefined ? 0 : Math.trunc(Number(data.offset));
        const jobs = await query.latest().orderByDesc('id').offset(offset).limit(limit).get();

        const shown: Bag[] = [];
        for (const job of jobs) shown.push(await ServiceView.job(context, job, 3));

        return { total, offset, limit, jobs: shown };
    }

    private async serviceNames(context: McpContext, machine: Machine | null, reference: string): Promise<string[]> {
        if (machine === null) {
            let ref = phpTrim(reference);
            if (ref.startsWith('app:')) ref = ref.slice(4);
            return [ref];
        }
        let service: Bag;
        try {
            service = await context.service(machine, reference);
        } catch (e) {
            if (e instanceof ToolError) return [phpTrim(reference)];
            throw e;
        }

        return [service.key, service.app ?? null].filter((v): v is string => typeof v === 'string' && v !== '' && v !== '0');
    }
}
