/** App\Mcp\Tools\Deploy\UpdateAppSettings (update_app_settings). */
import { ValidationException } from '@/server/laravel/validation';
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { AppEdits } from '@/server/support/Deploys/AppEdits';
import { AppLimits } from '@/server/support/Deploys/AppLimits';
import { BuildSettings } from '@/server/support/Deploys/BuildSettings';
import { DeployOnPush } from '@/server/support/Deploys/DeployOnPush';
import { filled } from '@/server/support/Deploys/php';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { Scopes } from '../../Scopes';
import { ToolError } from '../../ToolError';
import { DeployTool } from './DeployTool';
import { Deploys } from './Deploys';

type Bag = Record<string, unknown>;

const isRecord = (v: unknown): v is Bag => v !== null && typeof v === 'object' && !Array.isArray(v);
const asBag = (v: unknown): Bag => (isRecord(v) ? v : Array.isArray(v) ? { ...v } : v === null || v === undefined ? {} : { 0: v });
const phpString = (v: unknown): string => (v === null || v === undefined || v === false ? '' : v === true ? '1' : String(v));

export class UpdateAppSettings extends DeployTool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\UpdateAppSettings';
    protected readonly toolName = 'update_app_settings';
    private readonly deploys = Deploys.make();

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(
            args,
            {
                machine: ['required', Deploys.reference()],
                app: ['required', Deploys.reference()],
                set: ['sometimes', 'array', 'max:50'],
                'set.*': ['nullable', 'string', 'max:10000'],
                remove: ['sometimes', 'array', 'max:50'],
                'remove.*': ['string', 'max:128'],
                only_newest_push: ['sometimes', 'boolean'],
                limits: ['sometimes', 'array'],
                ...Deploys.buildRules(),
                wait: Deploys.waitRules(),
            } as never,
            BuildSettings.messages('build.'),
        );

        const set: Record<string, string> = Object.fromEntries(Object.entries(asBag(data.set)).map(([k, v]) => [k, phpString(v)]));
        const remove = [...new Set(Object.values(asBag(data.remove)).map(phpString))];
        const pushSetting = Object.hasOwn(data, 'only_newest_push');
        const limitsGiven = Object.hasOwn(data, 'limits');
        const build = isRecord(data.build) || Array.isArray(data.build) ? asBag(data.build) : {};
        const flags = asBag(data.env_flags);
        const nothingElse = (): boolean => Object.keys(set).length === 0 && remove.length === 0 && !limitsGiven && Object.keys(build).length === 0 && Object.keys(flags).length === 0;
        if (nothingElse() && !pushSetting) throw new ToolError('Say what to change: set some settings, remove some, or give env_flags, build, limits or only_newest_push.');
        for (const name of [...Object.keys(set), ...remove]) {
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new ToolError(`${name} isn’t a setting name: use letters, digits and underscores, not starting with a digit.`);
        }
        const both = Object.keys(set).filter((name) => remove.includes(name));
        if (both.length > 0) throw new ToolError(both.join(', ') + ' can’t be both set and removed.');

        const machine = await context.machine(data.machine);
        const app = await Deploys.appName(context, machine, data.app);
        const spec = await AppDeploys.spec(machine, app);
        if (spec === null) throw new ToolError(`${app} was never deployed as an app on ${machine.name}. list_deploys shows its deploys.`);
        const last = await Deploys.lastDeploy(machine, app);
        if (limitsGiven && last === null) throw new ToolError(`${app} has no successful deploy on ${machine.name} to limit yet. Fix what failed first; get_app shows why.`);

        const limits = limitsGiven ? await this.limits(machine, app, last!, asBag(data.limits)) : null;
        const before = AppLimits.setting(machine, app);
        const limitsChanged = limits !== null && ((before?.cpus ?? null) !== limits.cpus || (before?.memoryMb ?? null) !== limits.memory_mb);

        if (pushSetting) {
            await this.savePushSetting(context, machine, app, Boolean(data.only_newest_push) && data.only_newest_push !== '0' && data.only_newest_push !== 'false');
            if (nothingElse()) {
                return { machine: { id: machine.id, name: machine.name }, app, deployOnPush: DeployOnPush.setting(machine, app), note: 'Saved. Nothing was deployed.' };
            }
        }

        const repo = String(spec.repo ?? '');
        if (Deploys.fromUpload(repo) && !((await Deploys.upload(repo))?.usable() ?? false)) {
            throw new ToolError('The code uploaded for the live version has been cleared, so it can’t be deployed again. Upload it again on the app’s page in the dashboard, then change its settings.');
        }

        const env = BuildSettings.valuesOf(spec);
        const missing = remove.filter((name) => !Object.hasOwn(env, name));
        if (missing.length > 0) throw new ToolError(missing.join(', ') + ' isn’t one of ' + app + '’s settings. get_app lists them.');
        const builds = await Deploys.check(() => AppEdits.build(machine, app, spec, build, 'build.'));
        const edit = await Deploys.check(() => AppEdits.env(machine, app, builds.spec, set, remove, flags));
        const changed = Object.keys(set).filter((name) => (env[name] ?? null) !== set[name]);
        if (edit.changed.length === 0 && builds.changed.length === 0 && !limitsChanged) {
            throw new ToolError(Object.keys(set).length === 0 && Object.keys(flags).length === 0 && Object.keys(build).length === 0 ? 'Those limits are already set: nothing to change.' : 'That’s how it’s set already: nothing to change.');
        }
        const busy = await AppDeploys.busy(machine, app);
        if (busy !== null) throw new ToolError(`${app} is deploying now (job ${busy.id}). Wait for it to finish, then change its settings.`);

        await this.deploys.requireAvailable(machine);
        const next = { ...edit.spec };
        if (!AppDeploys.isImage(next)) next.commit = await AppDeploys.liveCommit(machine, app, next);

        const old = machine.app_settings;
        if (limitsChanged) await AppLimits.store(machine, app, limits!);
        let job: DaemonJob;
        try {
            job = await this.deploys.deploy(context, machine, next);
        } catch (e) {
            if (e instanceof ToolError) await machine.forceFill({ app_settings: old }).save();
            throw e;
        }
        if (limitsChanged) await context.record('app.limits', app, machine, Object.fromEntries(Object.entries(limits!).filter(([, v]) => v !== null)));
        if (builds.changed.length > 0) await context.record('app.build', app, machine, { changed: builds.changed });
        job = await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0)));

        return {
            jobId: job.id,
            state: job.state,
            machine: { id: machine.id, name: machine.name },
            app,
            commit: filled(repo) && !Deploys.fromUpload(repo) ? (next.commit ?? null) : null,
            added: changed.filter((name) => !Object.hasOwn(env, name)),
            replaced: changed.filter((name) => Object.hasOwn(env, name)),
            removed: remove,
            settings: Object.keys(BuildSettings.valuesOf(next)),
            buildChanged: builds.changed,
            job: await Present.job(job, 20),
            deployOnPush: pushSetting ? DeployOnPush.setting(machine, app) : null,
            limits: limitsGiven ? AppLimits.setting(machine, app) : null,
            deploymentsUrl: context.url(`/machines/${machine.id}?job=${job.id}`),
            next: 'It’s deployed again with the new settings, and takes over once it passes its health check. Follow it with get_job (id ' + job.id + ').',
        };
    }

    private async limits(machine: Machine, app: string, live: DaemonJob, given: Bag): Promise<{ cpus: number | null; memory_mb: number | null }> {
        const reason = AppLimits.unavailable(machine, live);
        if (reason !== null) throw new ToolError(reason);
        const current = AppLimits.setting(machine, app);

        try {
            return await AppLimits.validate(machine, {
                cpus: Object.hasOwn(given, 'cpus') ? given.cpus : (current?.cpus ?? null),
                memory_mb: Object.hasOwn(given, 'memory_mb') ? given.memory_mb : (current?.memoryMb ?? null),
            });
        } catch (e) {
            if (e instanceof ValidationException) throw new ToolError(Object.values(e.errors).flat().map(String).join(' '));
            throw e;
        }
    }

    private async savePushSetting(context: McpContext, machine: Machine, app: string, onlyNewest: boolean): Promise<void> {
        const settings = { ...((machine.app_settings ?? {}) as Bag) };
        const before = DeployOnPush.setting(machine, app).onlyNewest;
        settings[app] = { ...asBag(settings[app]), push_only_newest: onlyNewest };
        await machine.forceFill({ app_settings: settings }).save();

        if (before !== onlyNewest) await context.record('app.settings', app, machine, { push_only_newest: onlyNewest });
    }
}
