/**
 * App\Support\Deploys\AppLimits (app/Support/Deploys/AppLimits.php): CPU and memory limits for
 * an app's container, set on the app's page and applied with each deploy (docker run --cpus and
 * --memory). Only a daemon that reports back the limits it ran the container with counts as
 * having applied them: an older one ignores them, and the page says so.
 */
import { Validator, ValidationException } from '@/server/laravel/validation';
import { blank, isNumeric } from '@/server/laravel/validation/support';
import type { DaemonJob } from '@/server/models/DaemonJob';
import { DeploySource } from '@/server/models/DeploySource';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { isRecord } from './php';

type Bag = Record<string, unknown>;

export interface Limits {
    cpus: number | null;
    memoryMb: number | null;
}

/** PHP round(): half away from zero, to `precision` decimals. */
function round(x: number, precision = 0): number {
    const factor = 10 ** precision;
    const value = Math.abs(x) * factor;
    // PHP pre-rounds to 15 significant digits so 1.005 * 100 rounds as written.
    const pre = Number(value.toPrecision(15));

    return (Math.sign(x) * Math.round(pre)) / factor;
}

export class AppLimits {
    static readonly MIN_CPUS = 0.01;
    static readonly MIN_MEMORY_MB = 32;

    static setting(machine: Machine, app: string): Limits | null {
        const limits = (machine.app_settings?.[app] as Bag | undefined)?.limits ?? null;
        if (!isRecord(limits)) return null;
        const cpus = isNumeric(limits.cpus) ? Number(limits.cpus) : null;
        const memory = isNumeric(limits.memory_mb) ? Math.trunc(Number(limits.memory_mb)) : null;

        return cpus === null && memory === null ? null : { cpus, memoryMb: memory };
    }

    /** What the live container runs with, as its daemon reported it. */
    static applied(deploy: DaemonJob | null): Limits | null {
        const limits = isRecord(deploy?.result) ? (deploy!.result as Bag).limits : null;
        if (!isRecord(limits)) return null;
        const cpus = isNumeric(limits.cpu_millis) ? round(Math.trunc(Number(limits.cpu_millis)) / 1000, 3) : null;
        const memory = isNumeric(limits.memory_mb) ? Math.trunc(Number(limits.memory_mb)) : null;

        return cpus === null && memory === null ? null : { cpus, memoryMb: memory };
    }

    /** The most a machine has, when its daemon has said. */
    static machineMax(machine: Machine): { cpus: number | null; memoryMb: number | null } {
        const facts = isRecord(machine.facts) ? machine.facts : {};
        const cores = Math.trunc(Number(facts.cpu_cores ?? 0)) || 0;
        const bytes = Math.trunc(Number(facts.memory_bytes ?? 0)) || 0;

        return { cpus: cores > 0 ? cores : null, memoryMb: bytes > 0 ? Math.floor(bytes / (1024 * 1024)) : null };
    }

    /** Why limits can't be set for this app, or null when they can. */
    static unavailable(machine: Machine, live: DaemonJob | null): string | null {
        const job = isRecord(live?.command) ? (live!.command as Bag).job : null;
        if (isRecord(job) && !blank(job.compose_file ?? null)) {
            return 'Limits work for apps that run as one container. This app runs from a Compose file, so set them there (cpus and mem_limit).';
        }
        if (!DaemonJobQueue.canLimitResources(machine)) {
            return `${machine.name}’s daemon is too old to limit an app’s CPU and memory. It updates itself, or run “sudo serverosd update” on the server.`;
        }

        return null;
    }

    /**
     * The job with the app's limits on it, when its daemon can apply them, and without any
     * otherwise: a redeploy copies the job before it, so limits taken off since are taken off
     * here too.
     */
    static forJob(machine: Machine, job: Bag): Bag {
        // Copies for another machine carry its app's limits already.
        if (job.elsewhere) return job;
        const { limits: _dropped, ...rest } = job;
        const setting = AppLimits.setting(machine, String(rest.service ?? ''));
        if (setting === null || !blank(rest.compose_file ?? null) || !DaemonJobQueue.canLimitResources(machine)) return rest;

        const limits: Record<string, number> = {};
        if (setting.cpus !== null) limits.cpu_millis = Math.trunc(round(setting.cpus * 1000));
        if (setting.memoryMb !== null) limits.memory_mb = setting.memoryMb;

        return { ...rest, limits };
    }

    /**
     * Check limits against the machine: at least a hundredth of a CPU and 32 MB, at most what
     * the machine has when its daemon has said. $input has cpus and memory_mb, either null for
     * no limit.
     */
    static async validate(machine: Machine, input: Bag): Promise<{ cpus: number | null; memory_mb: number | null }> {
        const max = AppLimits.machineMax(machine);
        const data = await Validator.make(
            input,
            {
                cpus: ['present', 'nullable', 'numeric', `min:${AppLimits.MIN_CPUS}`, `max:${max.cpus ?? 1024}`],
                memory_mb: ['present', 'nullable', 'integer', `min:${AppLimits.MIN_MEMORY_MB}`, `max:${max.memoryMb ?? 4 * 1024 * 1024}`],
            },
            {
                'cpus.min': `Give it at least ${AppLimits.MIN_CPUS} of a CPU.`,
                'cpus.max': max.cpus === null ? 'That’s more CPUs than a machine has.' : `${machine.name} has ${max.cpus} ${max.cpus === 1 ? 'CPU' : 'CPUs'}, so the limit can’t be more.`,
                'memory_mb.min': `Give it at least ${AppLimits.MIN_MEMORY_MB} MB of memory.`,
                'memory_mb.max': max.memoryMb === null ? 'That’s more memory than a machine has.' : `${machine.name} has ${max.memoryMb} MB of memory, so the limit can’t be more.`,
            },
        ).validate();

        return {
            cpus: data.cpus === null || data.cpus === undefined ? null : round(Number(data.cpus), 3),
            memory_mb: data.memory_mb === null || data.memory_mb === undefined ? null : Math.trunc(Number(data.memory_mb)),
        };
    }

    static async store(machine: Machine, app: string, limits: { cpus: number | null; memory_mb: number | null }): Promise<void> {
        const settings = structuredClone((machine.app_settings ?? {}) as Record<string, Bag>);
        settings[app] = isRecord(settings[app]) ? settings[app] : {};
        if (limits.cpus === null && limits.memory_mb === null) delete settings[app].limits;
        else settings[app].limits = limits;
        await machine.forceFill({ app_settings: settings }).save();
    }

    /**
     * Save the app's limits and deploy its live version again with them, like changing its
     * settings does. Nothing is saved if it can't deploy.
     */
    async change(
        machine: Machine,
        app: string,
        input: Bag,
        user: User,
        queue: DaemonJobQueue = DaemonJobQueue.make(),
    ): Promise<{ limits: { cpus: number | null; memory_mb: number | null }; job: DaemonJob | null }> {
        const fail = (message: string): never => {
            throw ValidationException.withMessages({ limits: [message] });
        };
        const { AppVersionController } = await import('@/server/http/controllers/AppVersionController');
        const live = await AppVersionController.lastDeployOf(machine, app);
        if (live === null || !live.isRetryable()) fail(`${app} has no deploy to change yet.`);
        const reason = AppLimits.unavailable(machine, live);
        if (reason !== null) fail(reason);
        const limits = await AppLimits.validate(machine, input);
        const before = AppLimits.setting(machine, app);
        if ((before?.cpus ?? null) === limits.cpus && (before?.memoryMb ?? null) === limits.memory_mb) return { limits, job: null };

        const job = (live!.command as Bag).job as Bag;
        const repo = String(job.repo ?? '');
        if (repo.includes('/api/deploy-sources/') && !((await DeploySource.fromRepoUrl(repo))?.usable() ?? false)) {
            fail(`The code uploaded for ${app}’s live version has been cleared. Upload it again first.`);
        }
        const unavailable = await queue.unavailable(machine, 'deploy');
        if (unavailable !== null) fail(unavailable);

        const old = machine.app_settings;
        await AppLimits.store(machine, app, limits);
        try {
            return { limits, job: await queue.deploy(machine, user, job) };
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            await machine.forceFill({ app_settings: old }).save();
            return fail(e.message);
        }
    }
}
