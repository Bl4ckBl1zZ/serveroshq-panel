/** App\Mcp\Tools\Service\GetServiceLogs (get_service_logs): asks the machine for a service's latest lines. */
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { McpContext } from '../../McpContext';
import { ServiceTool } from './ServiceTool';
import { ServiceView } from './ServiceView';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

const LINE_CHARS = 2000;
const TOTAL_CHARS = 200_000;

const phpTrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
const chars = (s: string): string[] => Array.from(s);

export class GetServiceLogs extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\GetServiceLogs';
    protected readonly toolName = 'get_service_logs';
    private readonly work = ServiceWork.make();

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, {
            ...ServiceWork.serviceArguments(),
            lines: ['sometimes', 'integer', 'between:10,5000'],
            contains: ['sometimes', 'string', 'max:200'],
            wait: ServiceWork.waitRules(),
        } as never);
        const [machine, service] = await ServiceWork.find(context, data);
        ServiceWork.requireManaged(service);

        const key = String(service.key);
        const lines = data.lines === undefined || data.lines === null ? 200 : Math.trunc(Number(data.lines));
        let job = await this.work.queue(context, machine, 'service_logs', { type: 'service_logs', service: key, lines }, key);
        job = await context.waitForJob(job, data.wait === undefined || data.wait === null ? 20 : Math.trunc(Number(data.wait)));

        const answer = {
            service: { key, name: service.display, machine: { id: machine.id, name: machine.name } },
            jobId: job.id,
            state: job.state,
        };
        if (job.state !== 'succeeded') {
            return {
                ...answer,
                job: await ServiceView.job(context, job, 10),
                note: job.isActive()
                    ? 'The machine hasn’t answered yet. Call get_job with this jobId in a few seconds: the lines are in result.lines.'
                    : 'Couldn’t read the logs: see job.error.',
            };
        }

        return { ...answer, ...this.lines(job, typeof data.contains === 'string' ? data.contains : null) };
    }

    private lines(job: DaemonJob, contains: string | null): Bag {
        const result = (job.result ?? {}) as Bag;
        const source = Array.isArray(result.lines) ? result.lines : Object.values((job.log ?? []) as unknown as Record<string, unknown>);
        const all = source.filter((line): line is string => typeof line === 'string');
        const needle = phpTrim(String(contains ?? '')).toLowerCase();
        const matching = needle === '' ? all : all.filter((line) => line.toLowerCase().includes(needle));
        const kept: string[] = [];
        let total = 0;
        let cut = false;
        for (let i = matching.length - 1; i >= 0; i--) {
            const split = chars(matching[i]);
            const line = split.length > LINE_CHARS ? split.slice(0, LINE_CHARS).join('') + '…' : matching[i];
            const length = chars(line).length;
            if (total + length > TOTAL_CHARS) {
                cut = true;
                break;
            }
            total += length;
            kept.push(line);
        }

        return {
            lines: kept.reverse(),
            count: kept.length,
            fetched: all.length,
            truncated: cut,
            note: cut ? 'Too much to return at once: these are the newest lines. Ask for fewer lines, or filter with contains.' : null,
        };
    }
}
