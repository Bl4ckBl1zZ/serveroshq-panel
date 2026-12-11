/** App\Mcp\Tools\Deploy\UpdateAppScaling (update_app_scaling). */
import { AppVersionController } from '@/server/http/controllers/AppVersionController';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { Machine } from '@/server/models/Machine';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Deploys } from './Deploys';

const FIELDS = [
    'mode', 'replicas', 'min', 'max', 'cpu_target', 'memory_target', 'rps_target',
    'p95_target_ms', 'up_cooldown_secs', 'down_cooldown_secs', 'max_step',
    'coordinated_rollout', 'shared_storage', 'compose_service', 'nodes',
];

export class UpdateAppScaling extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\UpdateAppScaling';

    name(): string {
        return 'update_app_scaling';
    }

    title(): string {
        return 'Update an app’s scaling settings';
    }

    description(): string {
        return 'Configures manual or automatic horizontal scaling for an app, including copy limits, CPU/memory/RPS/p95 targets, cooldowns, max step size, secondary project machines, coordinated rollouts, shared storage confirmation, and stateless Compose service scaling.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            machine: Schema.machine(),
            app: Schema.string('The app: the name it was deployed as (like shop), or app:<name>.', null, 300),
            mode: Schema.string('Scaling mode.', [...AppScaling.MODES]),
            replicas: Schema.integer('Desired copies when mode is manual.', 1, AppScaling.MAX),
            min: Schema.integer('Minimum copies when mode is auto.', 1, AppScaling.MAX),
            max: Schema.integer('Maximum copies when mode is auto.', 1, AppScaling.MAX),
            cpu_target: Schema.integer('Target CPU % per copy (20 to 95).', AppScaling.MIN_TARGET, AppScaling.MAX_TARGET),
            memory_target: Schema.integer('Optional target memory % per copy (30 to 95).', AppScaling.MIN_MEMORY_TARGET, AppScaling.MAX_MEMORY_TARGET),
            rps_target: Schema.integer('Optional target requests per second per copy.', AppScaling.MIN_RPS_TARGET, AppScaling.MAX_RPS_TARGET),
            p95_target_ms: Schema.integer('Optional target p95 latency in milliseconds.', AppScaling.MIN_P95_TARGET_MS, AppScaling.MAX_P95_TARGET_MS),
            up_cooldown_secs: Schema.integer('Cooldown seconds after scaling up.', AppScaling.MIN_UP_COOLDOWN, AppScaling.MAX_UP_COOLDOWN),
            down_cooldown_secs: Schema.integer('Cooldown seconds before scaling down.', AppScaling.MIN_DOWN_COOLDOWN, AppScaling.MAX_DOWN_COOLDOWN),
            max_step: Schema.integer('Most copies added in a single scale-up step.', AppScaling.MIN_STEP, AppScaling.MAX_STEP),
            coordinated_rollout: Schema.boolean('Stage new releases on every machine before switching traffic.'),
            shared_storage: Schema.boolean('Confirm read-write volumes use shared external storage across copies.'),
            compose_service: Schema.string('Stateless service name to scale in a Compose app.', null, 63),
            nodes: Schema.array(Schema.integer('Machine id on the app’s project network.'), 'Secondary machines that may run copies of this app.', AppScaling.MAX),
            wait: Deploys.waitSchema(),
        }, ['machine', 'app', 'mode']);
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { machine: ['required', Deploys.reference()], app: ['required', Deploys.reference()], wait: Deploys.waitRules() } as never);
        const machine = await context.machine(data.machine);
        const app = await Deploys.appName(context, machine, data.app);
        if ((await AppVersionController.lastDeployOf(machine, app)) === null) {
            throw new ToolError(`${app} wasn’t deployed from code, so it can’t be scaled here.`);
        }

        const input = Object.fromEntries(Object.entries(args).filter(([key]) => FIELDS.includes(key)));
        const before = await AppScaling.setting(machine, app);

        let changed;
        try {
            changed = await AppScaling.make().change(machine, app, input, context.user);
        } catch (e) {
            if (e instanceof ValidationException) throw new ToolError(Object.values(e.errors).map((m) => String(m[0])).join(' '));
            throw e;
        }

        const after = changed.setting;
        let job = changed.job;
        if (job !== null) job = await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0)));

        // PHP's `$before === $after`: the same keys, in the same order, with the same values.
        const same = before.mode === after.mode && JSON.stringify(before) === JSON.stringify(after);
        if (same && job === null) {
            AuditContext.nothingChanged();
        } else {
            const nodes = after.nodes.length === 0 ? {} : { nodes: await Machine.query().whereKey(after.nodes).orderBy('name').pluck<string>('name') };
            await Activity.record(context.workspace, 'app.scaling', app, machine, context.user, after.mode === 'manual'
                ? { mode: 'manual', replicas: after.replicas, ...nodes }
                : after.mode === 'auto'
                    ? { mode: 'auto', min: after.min, max: after.max, cpu_target: after.cpuTarget, ...nodes }
                    : { mode: 'off' });
        }

        const fresh = (await machine.fresh()) ?? machine;

        return {
            machine: { id: fresh.id, name: fresh.name },
            app,
            jobId: job?.id ?? null,
            job: job === null ? null : await Present.job(job, 20),
            scaling: await AppScaling.props(fresh, app),
        };
    }
}
