/**
 * App\Http\Controllers\AppVersionController (app/Http/Controllers/AppVersionController.php): an
 * app's versions and the switches that deploy it again: a new upload, rolling back, its
 * settings, its limits and its domains.
 *
 *   store            POST {workspace}/machines/{machine}/apps/{service}/versions   workspace.apps.versions.store    #[Audited]
 *   rollback         POST {workspace}/machines/{machine}/apps/{service}/rollback   workspace.apps.rollback          #[Audited]
 *   variables        GET  {workspace}/machines/{machine}/apps/{service}/variables  workspace.apps.variables
 *   updateVariables  PUT  {workspace}/machines/{machine}/apps/{service}/variables  workspace.apps.variables.update  #[Audited]
 *   settings         PUT  {workspace}/machines/{machine}/apps/{service}/settings   workspace.apps.settings          #[Audited]
 *   limits           PUT  {workspace}/machines/{machine}/apps/{service}/limits     workspace.apps.limits            #[Audited]
 *   domain           POST {workspace}/machines/{machine}/apps/{service}/domain     workspace.apps.domain            #[Audited]
 *
 * The class keeps PHP's static helpers (lastDeploy, lastDeployOf, limitsProps, databaseProps,
 * mentions), which other code calls.
 */
import { Gate } from '@/server/auth/gate';
import { app } from '@/server/laravel/container';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { DeploySource } from '@/server/models/DeploySource';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppDatabase } from '@/server/support/Deploys/AppDatabase';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { AppDomainChange } from '@/server/support/Deploys/AppDomainChange';
import { AppLimits, type Limits } from '@/server/support/Deploys/AppLimits';
import { AppVersions } from '@/server/support/Deploys/AppVersions';
import { DeployOnPush } from '@/server/support/Deploys/DeployOnPush';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { EnvFile } from '@/server/support/Deploys/EnvFile';
import { isRecord, isRuntimeException, pregMatch, truthy } from '@/server/support/Deploys/php';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { GitLabHooks } from '@/server/support/Integrations/GitLab/GitLabHooks';
import { GitLabRepositories } from '@/server/support/Integrations/GitLab/GitLabRepositories';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { AppSettings } from '@/server/support/Projects/AppSettings';
import { abortIf, abortUnless, json } from '../responses';
import type { Handler } from '../types';

type Bag = Record<string, unknown>;

const specOf = (job: DaemonJob | null): Bag | null => {
    const command = isRecord(job?.command) ? (job!.command as Bag) : null;
    return command !== null && isRecord(command.job) ? command.job : null;
};

export class AppVersionController {
    static async lastDeploy(machine: Machine, container: string | null): Promise<DaemonJob | null> {
        const match = /^\/?serveros-(.+)-[0-9a-f]{12}(?:-b)?\n?$/.exec(container ?? '');
        if (match === null) return null;

        return AppVersionController.lastDeployOf(machine, match[1]);
    }

    /** The last deploy of the app on the machine that worked, built from code (not an image). */
    static async lastDeployOf(machine: Machine, service: string): Promise<DaemonJob | null> {
        // A few at a time: each holds its log, and the newest is nearly always the one.
        const jobs = DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', service).where('state', 'succeeded').latest().orderByDesc('id').lazy(5);
        for await (const job of jobs) {
            if (AppDeploys.isApp((job.command as Bag | null)?.job ?? null)) return job;
        }
        return null;
    }

    static limitsProps(machine: Machine, deploy: DaemonJob): { setting: Limits | null; applied: Limits | null; unavailable: string | null; max: { cpus: number | null; memoryMb: number | null } } {
        return {
            setting: AppLimits.setting(machine, String(deploy.service)),
            applied: AppLimits.applied(deploy),
            unavailable: AppLimits.unavailable(machine, deploy),
            max: AppLimits.machineMax(machine),
        };
    }

    static databaseProps(machine: Machine, deploy: DaemonJob): Bag {
        const env = specOf(deploy)?.env;
        const current = AppDatabase.for(machine, String(deploy.service), isRecord(env) ? env : {});

        return {
            setting: AppDatabase.setting(machine, String(deploy.service)),
            current: current === null ? null : { name: String(current.name ?? '').replace(/^\/+/, ''), display: ServiceLabels.display(machine, current) },
            options: AppDatabase.candidates(machine).map((s) => ({ value: ServiceLabels.identity(s), label: ServiceLabels.display(machine, s) })),
        };
    }

    /** The settings that name the app's main domain (only the main domain moves with "Also update settings"). */
    static mentions(deploy: DaemonJob): string[] {
        const job = specOf(deploy) ?? {};
        const main = DeployRequest.plainDomains(toList(job.domains))[0] ?? null;
        if (main === null) return [];
        const pattern = DeployRequest.hostPattern(main);
        const mentions = (values: unknown): string[] =>
            Object.entries(isRecord(values) ? values : Array.isArray(values) ? { ...values } : {})
                .filter(([, value]) => typeof value === 'string' && pregMatch(pattern, value))
                .map(([key]) => key);

        const names = mentions(job.env ?? []);
        const files = isRecord(job.files) ? job.files : Array.isArray(job.files) ? { ...job.files } : {};
        for (const file of mentions(files)) {
            for (const line of String((files as Bag)[file]).split(/\r\n|\n|\r/)) {
                const m = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
                if (m !== null && pregMatch(pattern, line)) names.push(m[1]);
            }
        }

        return [...new Set(names)];
    }
}

export const audit: ControllerAudit = {
    store: Audited,
    rollback: Audited,
    updateVariables: Audited,
    settings: Audited,
    limits: Audited,
    domain: Audited,
};

async function authorize(workspace: Workspace, machine: Machine): Promise<void> {
    await Gate.authorize('manageMachines', workspace);
    abortUnless(machine.workspace_id === workspace.id, 404);
}

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = req.routeParameter<string>('service');
    await authorize(workspace, machine);

    const token = String((await req.validate({ source: ['required', 'string', 'size:48'] })).source);
    const source = await DeploySource.query().where('workspace_id', workspace.id).where('token', token).first();
    if (source === null || !source.usable()) throw ValidationException.withMessages({ source: ['That upload has expired. Upload it again.'] });

    const last = await AppDeploys.spec(machine, service);
    abortIf(last === null || AppDeploys.isImage(last), 404, 'This service wasn’t deployed from code.');

    const queue = DaemonJobQueue.make();
    const reason = await queue.unavailable(machine, 'deploy');
    if (reason !== null) return json({ error: reason }, 409);

    const job = { ...last!, repo: source.repoUrl(), commit: source.commit };

    let record: DaemonJob;
    try {
        record = await queue.deploy(machine, req.user<User>() as User, job);
    } catch (e) {
        if (!isRuntimeException(e)) throw e;
        return json({ error: e.message }, 503);
    }

    // Uploaded code has no repository to push to, so deploying each push stops.
    const stopped = DeployOnPush.setting(machine, service).on;
    if (stopped) {
        const settings = structuredClone((machine.app_settings ?? {}) as Record<string, Bag>);
        settings[service] = { ...(isRecord(settings[service]) ? settings[service] : {}), deploy_on_push: false };
        await machine.forceFill({ app_settings: settings }).save();
        await Activity.record(workspace, 'app.settings', service, machine, null, { deploy_on_push: false, reason: 'upload' });
    }

    return json({ jobId: record.id, state: 'queued', pushDeploysStopped: stopped }, 202);
};

export const rollback: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = req.routeParameter<string>('service');
    await authorize(workspace, machine);

    const data = await req.validate({
        commit: ['required', 'string', 'max:64'],
        with_data: ['sometimes', 'boolean'],
        confirm: ['required', 'string', 'max:255'],
    });
    if (data.confirm !== service) return json({ errors: { confirm: ['Type the app’s name to confirm.'] } }, 422);

    let job: DaemonJob;
    try {
        job = await AppVersions.make().rollback(machine, req.user<User>() as User, service, String(data.commit), truthy(data.with_data ?? false));
    } catch (e) {
        if (!isRuntimeException(e)) throw e;
        return json({ error: e.message }, 409);
    }

    return json({ jobId: job.id, state: 'queued' }, 202);
};

async function appOnly(machine: Machine, service: string): Promise<void> {
    const last = await AppSettings.lastDeploy(machine, service);
    abortUnless(AppDeploys.isApp(specOf(last)), 404, 'This service wasn’t deployed from code.');
}

export const variables: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = req.routeParameter<string>('service');
    await authorize(workspace, machine);
    await appOnly(machine, service);

    return json(await AppSettings.make().readApp(machine, service));
};

export const updateVariables: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = req.routeParameter<string>('service');
    await authorize(workspace, machine);
    await appOnly(machine, service);
    const data = await req.validate({
        set: ['array', `max:${EnvFile.MAX_VARIABLES}`],
        'set.*': ['nullable', 'string', `max:${EnvFile.MAX_VALUE_BYTES}`],
        remove: ['array', `max:${EnvFile.MAX_VARIABLES}`],
        'remove.*': ['string', 'max:128'],
    });

    const set = Object.fromEntries(Object.entries(isRecord(data.set) ? data.set : Array.isArray(data.set) ? { ...data.set } : {}).map(([k, v]) => [k, v === null || v === undefined ? '' : String(v)]));
    const remove = toList(data.remove ?? []).map((v) => String(v));
    const changed = await AppSettings.make().writeApp(machine, service, set, remove, req.user<User>() as User);
    if (changed.length === 0) AuditContext.nothingChanged();
    else await Activity.record(workspace, 'app.variables', service, machine, null, { names: changed });

    return json({ changed, jobId: changed.length === 0 ? null : ((await AppSettings.lastDeploy(machine, service))?.id ?? null) });
};

export const settings: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = req.routeParameter<string>('service');
    await authorize(workspace, machine);
    const spec = await AppDeploys.spec(machine, service);
    abortIf(spec === null, 404, 'This service wasn’t deployed from code.');

    const databases = AppDatabase.candidates(machine).map((s) => ServiceLabels.identity(s));
    const data = await req.validate(
        {
            snapshot_before: ['sometimes', 'boolean'],
            database: ['sometimes', 'string', Rule.in(['auto', 'none', ...databases])],
            deploy_on_push: ['sometimes', 'boolean'],
            push_branch: ['sometimes', 'string', 'max:200', `regex:${DeployOnPush.BRANCH_PATTERN_PHP}`],
            push_only_newest: ['sometimes', 'boolean'],
        },
        { 'database.in': 'That database isn’t on this machine.', 'push_branch.regex': 'That isn’t a branch name.' },
    );

    const repo = typeof spec!.repo === 'string' ? spec!.repo : null;
    const gitlab = DeployOnPush.repoName(repo) === null ? await gitlabRepositories().find(workspace, repo) : null;
    const hooks = app.make<GitLabHooks>('App\\Support\\Integrations\\GitLab\\GitLabHooks', () => new GitLabHooks());
    if (truthy(data.deploy_on_push ?? false) && gitlab !== null) {
        try {
            await hooks.ensure(gitlab[0], gitlab[1]);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            return json({ errors: { deploy_on_push: [e.message] } }, 422);
        }
    } else if (truthy(data.deploy_on_push ?? false)) {
        const problem = await DeployOnPush.cannotWatch(workspace, repo);
        if (problem !== null) return json({ message: problem, errors: { deploy_on_push: [problem] } }, 422);
    }

    const all = structuredClone((machine.app_settings ?? {}) as Record<string, Bag>);
    const before: Bag = isRecord(all[service]) ? all[service] : {};
    const given: Bag = {};
    for (const key of ['snapshot_before', 'database', 'deploy_on_push', 'push_branch', 'push_only_newest']) {
        if (key in data) given[key] = castBoolean(key, data[key]);
    }
    all[service] = { ...before, ...given };
    if (truthy(data.deploy_on_push ?? false)) all[service].push_user_id = (req.user<User>() as User).id;
    await machine.forceFill({ app_settings: all }).save();

    if (gitlab !== null && 'deploy_on_push' in data && !truthy(data.deploy_on_push)) await hooks.sync(workspace);

    const changed = Object.fromEntries(Object.entries(all[service]).filter(([key, value]) => key !== 'push_user_id' && !samePhp(before[key] ?? null, value)));
    if (Object.keys(changed).length > 0) await Activity.record(workspace, 'app.settings', service, machine, null, changed);
    else AuditContext.nothingChanged();

    return json({ snapshotBefore: machine.snapshotsBeforeDeploy(service), database: AppDatabase.setting(machine, service), deployOnPush: DeployOnPush.setting(machine, service) });
};

export const limits: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = req.routeParameter<string>('service');
    await authorize(workspace, machine);
    abortIf((await AppVersionController.lastDeployOf(machine, service)) === null, 404, 'This service wasn’t deployed from code.');

    const changed = await new AppLimits().change(machine, service, { cpus: req.input('cpus') ?? null, memory_mb: req.input('memory_mb') ?? null }, req.user<User>() as User, DaemonJobQueue.make());
    if (changed.job === null) AuditContext.nothingChanged();
    else await Activity.record(workspace, 'app.limits', service, machine, null, Object.fromEntries(Object.entries(changed.limits).filter(([, v]) => v !== null)));

    return json({ limits: AppLimits.setting(machine, service), jobId: changed.job?.id ?? null });
};

export const domain: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = req.routeParameter<string>('service');
    await authorize(workspace, machine);

    req.merge({ domain: DeployRequest.bareDomain(req.input('domain')) });
    const data = await req.validate(
        {
            domain: ['required', 'string', 'max:253', `regex:${DeployRequest.DOMAIN_PATTERN}`],
            wildcard: ['sometimes', 'boolean'],
            others: ['sometimes', 'array', `max:${AppDomainChange.MAX_OTHER_DOMAINS}`],
            'others.*': ['string', 'max:300'],
            move_settings: ['sometimes', 'boolean'],
        },
        { 'domain.regex': 'Enter a domain like app.example.com.' },
    );

    const last = await AppDomainChange.liveDeployOf(machine, service);
    abortIf(last === null, 404, 'This service wasn’t deployed from code or an image.');
    // Before the change is built: an upload is committed again in it.
    const queue = DaemonJobQueue.make();
    const reason = await queue.unavailable(machine, 'deploy');
    if (reason !== null) return json({ error: reason }, 409);

    const changed = await AppDomainChange.make().job(
        machine,
        last!,
        String(data.domain),
        req.has('wildcard') ? req.boolean('wildcard') : null,
        'others' in data ? toList(data.others) : null,
        req.boolean('move_settings'),
    );

    let record: DaemonJob;
    try {
        record = await queue.deploy(machine, req.user<User>() as User, changed.job);
    } catch (e) {
        if (!isRuntimeException(e)) throw e;
        return json({ error: e.message }, 503);
    }

    return json({ jobId: record.id, state: 'queued' }, 202);
};

function gitlabRepositories(): GitLabRepositories {
    return app.make<GitLabRepositories>('App\\Support\\Integrations\\GitLab\\GitLabRepositories', () => new GitLabRepositories());
}

function toList(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    return isRecord(value) ? Object.values(value) : [];
}

/**
 * The validated value as PHP stores it: Laravel's `boolean` rule passes "1", "true", 1 and
 * friends through as given, and PHP keeps them as given too, so this does nothing but name it.
 */
function castBoolean(_key: string, value: unknown): unknown {
    return value;
}

/** PHP's !== on decoded JSON values. */
function samePhp(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;

    return JSON.stringify(a) === JSON.stringify(b);
}
