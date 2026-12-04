/** App\Mcp\Tools\Service\RunCommand (run_command): a shell command inside a container. */
import { McpContext } from '../../McpContext';
import { ToolError } from '../../ToolError';
import { ServiceTool } from './ServiceTool';
import { ServiceView } from './ServiceView';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

const TIMEOUT = 60;

const phpTrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

export class RunCommand extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\RunCommand';
    protected readonly toolName = 'run_command';
    private readonly work = ServiceWork.make();

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, {
            ...ServiceWork.serviceArguments(),
            command: ['required', 'string', 'max:2000'],
            wait: ServiceWork.waitRules(),
        } as never);
        const command = phpTrim(String(data.command));
        if (command === '') throw new ToolError('Invalid arguments: The command field is required.');
        const [machine, service] = await ServiceWork.find(context, data);
        ServiceWork.requireManaged(service);
        ServiceWork.requireContainer(service);
        if (!context.user.hasEnabledTwoFactorAuthentication()) {
            throw new ToolError('Turn on two-factor authentication to use the console: the person can do that in ServerOS under Settings → Security. Commands can’t run until then.');
        }

        const key = String(service.key);
        let job = await this.work.queue(context, machine, 'service_exec', { type: 'service_exec', service: key, command, timeout_secs: TIMEOUT }, key);
        job = await context.waitForJob(job, data.wait === undefined || data.wait === null ? McpContext.MAX_WAIT_SECONDS : Math.trunc(Number(data.wait)));
        const exit = ((job.result ?? {}) as Bag).exit_code ?? null;
        const numeric = typeof exit === 'number' || (typeof exit === 'string' && exit.trim() !== '' && !Number.isNaN(Number(exit)));

        return {
            service: { key, name: service.display, machine: { id: machine.id, name: machine.name } },
            command,
            jobId: job.id,
            state: job.state,
            finished: !job.isActive(),
            exitCode: numeric ? Math.trunc(Number(exit)) : null,
            output: ServiceView.output(job).slice(-500),
            error: job.error ?? null,
            note: job.isActive() ? 'Still running. Call get_job with this jobId for the rest of the output and the exit code.' : null,
        };
    }
}
