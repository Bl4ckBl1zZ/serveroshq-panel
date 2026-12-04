/** App\Mcp\Tools\Machine\CreatePackageRollout (app/Mcp/Tools/Machine/CreatePackageRollout.php). */
import { ValidationException } from '@/server/laravel/validation';
import { PackageRollouts } from '@/server/support/Machines/PackageRollouts';
import { ToolError } from '../../ToolError';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

const bool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true' || v === 'on' || v === 'yes';
const messages = (e: ValidationException): string => Object.values(e.errors).flat().join(' ');

export class CreatePackageRollout extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\CreatePackageRollout';

    name(): string {
        return "create_package_rollout";
    }

    title(): string {
        return "Roll out OS updates to machines";
    }

    description(): string {
        return "Installs operating system package updates on several machines as one rollout, like the Updates page. Choose packages (names as list_package_updates shows them) or all=true for every waiting update; mode \"latest\" installs the newest each machine offers, \"exact\" installs the version given for each package, which must be one list_package_updates shows offered on every chosen machine (versions differ between OS releases, so pick machines on the same one). machines: ids (default: every machine with one of the packages waiting). batch_size installs on that many machines at a time, each batch after the one before has finished (leave out for all at once); stop_on_failure (default true) stops before the next batch when one fails. reboot \"if_required\" restarts a machine whose install needs it, with its alerts held; \"never\" (default) leaves that to the person. scheduled_for (ISO 8601) starts it later. Machines that are offline at their turn are skipped, as are machines whose daemon is too old for exact versions. Package upgrades can restart the services they belong to. Call it first with confirm empty to see which machines it would run on (nothing is changed), tell the person, then call again with confirm set to the machine count as it says (like \"3 machines\"). get_package_rollout follows it.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"packages": {"type": "array", "items": {"type": "object", "properties": {"name": {"type": "string", "description": "The package name, like openssl.", "maxLength": 200}, "version": {"type": "string", "description": "The exact version (mode \"exact\" only), as list_package_updates lists it.", "maxLength": 128}}, "additionalProperties": false, "required": ["name"]}, "description": "The packages to install. Leave out with all=true.", "maxItems": 500}, "all": {"type": "boolean", "description": "Every waiting update on each machine, to its latest version."}, "mode": {"type": "string", "description": "latest (default) or exact.", "enum": ["latest", "exact"]}, "allow_downgrade": {"type": "boolean", "description": "Exact versions only: allow going back to an older version."}, "machines": {"type": "array", "items": {"type": "integer", "description": "A machine id."}, "description": "The machines, by id. Default: every machine with one of the packages waiting.", "maxItems": 2000}, "batch_size": {"type": "integer", "description": "Machines at a time (default: all at once).", "minimum": 1, "maximum": 1000}, "stop_on_failure": {"type": "boolean", "description": "Stop before the next batch when a machine fails (default true)."}, "reboot": {"type": "string", "description": "never (default) or if_required.", "enum": ["never", "if_required"]}, "scheduled_for": {"type": "string", "description": "When to start, ISO 8601, within 60 days. Leave out to start now.", "maxLength": 40}, "name": {"type": "string", "description": "A name for it (default: from the packages).", "maxLength": 120}, "confirm": {"type": "string", "description": "Type the machine count, like “3 machines” exactly, to confirm. Ask the person first: this can’t be undone.", "maxLength": 200}}, "additionalProperties": false, "required": ["confirm"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const rollouts = PackageRollouts.make();
        const input: Record<string, unknown> = { ...args, mode: args.mode ?? 'latest' };
        delete input.confirm;
        if ((input.packages === undefined || input.packages === null) && !bool(input.all ?? false)) {
            throw new ToolError('Say which packages to install, or all=true for every waiting update.');
        }

        let plan: Awaited<ReturnType<PackageRollouts['plan']>>;
        try {
            plan = await rollouts.plan(context.workspace, input);
        } catch (e) {
            if (!(e instanceof ValidationException)) throw e;
            throw new ToolError(messages(e));
        }
        const { machines, packages } = plan;

        const count = machines.length + (machines.length === 1 ? ' machine' : ' machines');
        const given = typeof args.confirm === 'string' ? args.confirm.trim() : '';
        if (given !== count) {
            const what = bool(args.all ?? false) ? 'every waiting update' : packages.map((p) => (p.name + ' ' + (p.version ?? '')).trim()).join(', ');
            const on =
                machines
                    .slice(0, 20)
                    .map((m) => m.name)
                    .join(', ') + (machines.length > 20 ? ' and ' + (machines.length - 20) + ' more' : '');
            throw new ToolError(
                (given === '' ? '' : 'confirm doesn’t match. ') +
                    `This installs ${what} on ${count}: ${on}. Package upgrades can restart the services they belong to. Check with the person first, then call again with confirm set to “${count}”. Nothing was changed.`,
            );
        }
        await ServerWork.throttle(context, 'package-rollout', 10);

        let rollout;
        try {
            rollout = await context.within(() => rollouts.create(context.workspace, context.user, input));
        } catch (e) {
            if (!(e instanceof ValidationException)) throw e;
            throw new ToolError(messages(e));
        }

        return {
            rollout: await PackageRollouts.detail(rollout),
            hint: 'get_package_rollout follows it. Machines are started a batch at a time, checked every minute.',
            url: context.url('/updates?view=rollouts'),
        };
    }
}
