/** App\Mcp\Tools\Machine\InstallUpdates (app/Mcp/Tools/Machine/InstallUpdates.php). */
import { canPick } from '@/server/http/controllers/MachineUpdatesController';
import { PackageUpdates } from '@/server/support/Machines/PackageUpdates';
import { UpdateRestarts } from '@/server/support/Machines/UpdateRestarts';
import { ToolError } from '../../ToolError';
import { MachineView } from './MachineView';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

const TIMEOUT = 1800;
const bool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true' || v === 'on' || v === 'yes';

export class InstallUpdates extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\InstallUpdates';

    name(): string {
        return "install_updates";
    }

    title(): string {
        return "Install operating system updates";
    }

    description(): string {
        return "Installs operating system updates on a machine with its package manager: all of them, only security updates (security_only), or just the packages named (names as get_updates_result lists them; needs a daemon that can, see canPick). Package upgrades can restart the services they belong to: get_updates_result lists, per package, the services it may restart (services: via \"unit\" means its upgrade restarts that service by convention, \"program\" that it may). Tell the person which services, ask first, and pass confirm set to the machine’s name exactly. Updates that may restart a service the machine protects are refused unless confirm_protected is true; ask the person about those services by name before setting it. One install at a time per machine. It runs as a job that can take many minutes: pass wait (up to 25 seconds) or follow it with get_updates_result (or get_job). If the result says a reboot is needed, reboot_machine does that, once the person agrees.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "The machine: its id or its name (as list_machines shows).", "maxLength": 120}, "confirm": {"type": "string", "description": "Type the machine’s name exactly, to confirm. Ask the person first: this can’t be undone.", "maxLength": 200}, "security_only": {"type": "boolean", "description": "Only security updates (default false: everything waiting). Ignored when packages are named."}, "packages": {"type": "array", "items": {"type": "string", "description": "A package name, like openssl or libc6:amd64.", "maxLength": 200}, "description": "Just these packages, by name.", "maxItems": 500}, "confirm_protected": {"type": "boolean", "description": "Install updates that may restart a service this machine protects. Only once the person has agreed to restarting those services."}, "wait": {"type": "integer", "description": "Seconds to wait for the job to finish before answering (0–25, default 0). Jobs that take longer keep running: follow them with get_job.", "minimum": 0, "maximum": 25}}, "additionalProperties": false, "required": ["machine", "confirm"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    private readonly work = new ServerWork();

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(
            args,
            {
                machine: ['required', ServerWork.reference()],
                confirm: ['nullable', 'string', 'max:200'],
                security_only: ['sometimes', 'boolean'],
                packages: ['sometimes', 'array', 'list', 'min:1', 'max:500'],
                'packages.*': ['string', 'max:200', 'not_regex:/-$/', 'regex:' + PackageUpdates.NAME_PATTERN_PCRE],
                confirm_protected: ['sometimes', 'boolean'],
                wait: ServerWork.waitRules(),
            },
            {
                'packages.*.regex': 'Package names are letters, digits and + . _ : ~ -, and can’t start with a dash.',
                'packages.*.not_regex': 'A package name can’t end with a dash.',
            },
        );
        const machine = await context.machine(data.machine);
        ServerWork.confirm(data, machine.name, 'machine', 'Package upgrades can restart the services they belong to.');
        await ServerWork.throttle(context, 'install-updates', 5);
        const hasPackages = data.packages !== undefined && data.packages !== null;
        const securityOnly = !hasPackages && bool(data.security_only ?? false);

        const running = await ServerWork.installing(machine);
        if (running !== null) {
            throw new ToolError(`Updates are already being installed on this machine (job ${running.id}). get_updates_result follows it.`);
        }
        if (hasPackages && !canPick(machine)) {
            throw new ToolError('This machine’s daemon can only install every update. Update it with “sudo serverosd update” to pick which ones.');
        }

        const packages = hasPackages ? [...new Set((data.packages as unknown[]).map(String))] : null;
        const installing = (await PackageUpdates.stored(machine)).filter((p) => (packages !== null ? packages.includes(p.name) : !securityOnly || p.security));
        const held = UpdateRestarts.heldBack(installing, await UpdateRestarts.protected(machine));
        const protectedUnits = [...new Set(held.flatMap((h) => h.units))];
        if (held.length > 0 && !bool(data.confirm_protected ?? false)) {
            throw new ToolError(
                'This may restart ' +
                    protectedUnits.join(' and ') +
                    ', which this machine protects (' +
                    held.map((h) => h.name).join(', ') +
                    '). Ask the person, then pass confirm_protected, or leave those packages out.',
            );
        }

        const [kind, job]: [string, Record<string, unknown>] =
            packages !== null ? ['package_install', { type: 'package_install', packages }] : ['package_updates', { type: 'package_updates', apply: true, security_only: securityOnly }];

        const record = await this.work.queue(context, machine, kind, job, TIMEOUT);
        await context.record('machine.update', machine.name, machine, {
            security_only: securityOnly,
            packages: packages !== null ? packages.length : null,
            ...(protectedUnits.length > 0 ? { protected: protectedUnits } : {}),
        });

        return {
            machine: { id: machine.id, name: machine.name },
            mayRestart: UpdateRestarts.summarise(installing),
            restartsKnown: UpdateRestarts.known(installing),
            ...MachineView.updatesJob(machine, await context.waitForJob(record, Math.trunc(Number(data.wait ?? 0)))),
        };
    }
}
