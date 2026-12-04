/** App\Mcp\Tools\Machine\InstallPackages (app/Mcp/Tools/Machine/InstallPackages.php). */
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { PackageUpdates } from '@/server/support/Machines/PackageUpdates';
import { Present } from '../../Present';
import { ToolError } from '../../ToolError';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

const TIMEOUT = 900;

export class InstallPackages extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\InstallPackages';

    name(): string {
        return "install_packages";
    }

    title(): string {
        return "Install packages on a machine";
    }

    description(): string {
        return "Installs operating system packages a machine doesn’t have yet, by name, from the repositories it already has (apt on Debian and Ubuntu, dnf or yum on RHEL-likes): for example git, which deploys from a Git repository need on the machine, or unzip. Up to 20 at a time. It can’t add repositories, remove packages or run commands, and packages already installed are left as they are (to upgrade those, use install_updates). Installing changes the machine, so ask the person first and pass confirm set to the machine’s name exactly. It runs as a job: pass wait (up to 25 seconds) or follow it with get_job. Needs daemon 0.1.1-pre.35 or newer.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "The machine: its id or its name (as list_machines shows).", "maxLength": 120}, "packages": {"type": "array", "items": {"type": "string", "description": "A package name as the machine’s package manager knows it, like git or build-essential.", "maxLength": 200}, "description": "The packages to install.", "maxItems": 20}, "confirm": {"type": "string", "description": "Type the machine’s name exactly, to confirm. Ask the person first: this can’t be undone.", "maxLength": 200}, "wait": {"type": "integer", "description": "Seconds to wait for the job to finish before answering (0–25, default 0). Jobs that take longer keep running: follow them with get_job.", "minimum": 0, "maximum": 25}}, "additionalProperties": false, "required": ["machine", "packages", "confirm"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    static readonly MAX = 20;

    private readonly work = new ServerWork();

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(
            args,
            {
                machine: ['required', ServerWork.reference()],
                packages: ['required', 'array', 'list', 'min:1', 'max:' + InstallPackages.MAX],
                'packages.*': ['string', 'max:200', 'not_regex:/-$/', 'regex:' + PackageUpdates.NAME_PATTERN_PCRE],
                confirm: ['nullable', 'string', 'max:200'],
                wait: ServerWork.waitRules(),
            },
            {
                'packages.*.regex': 'Package names are letters, digits and + . _ : ~ -, and can’t start with a dash.',
                'packages.*.not_regex': 'A package name can’t end with a dash.',
            },
        );
        const machine = await context.machine(data.machine);
        ServerWork.confirm(data, machine.name, 'machine', 'Installing packages changes the machine.');
        await ServerWork.throttle(context, 'install-packages', 5);

        if (!DaemonJobQueue.canAddPackages(machine)) {
            throw new ToolError(`${machine.name}’s daemon is too old to install new packages. Update it with “sudo serverosd update” on the machine, or install them over SSH.`);
        }
        const running = await ServerWork.installing(machine);
        if (running !== null) {
            throw new ToolError(`Packages are already being installed on this machine (job ${running.id}). Wait for it to finish: get_job follows it.`);
        }

        const packages = [...new Set((data.packages as unknown[]).map(String))];
        let job = await this.work.queue(context, machine, 'package_add', { type: 'package_add', packages }, TIMEOUT);
        await context.record('machine.packages_add', machine.name, machine, { packages });
        job = await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0)));

        return {
            machine: { id: machine.id, name: machine.name },
            packages,
            jobId: job.id,
            state: job.state,
            job: await Present.job(job, 20),
            url: context.url(`/machines/${machine.id}`),
        };
    }
}
