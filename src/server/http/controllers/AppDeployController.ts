/**
 * App\Http\Controllers\AppDeployController (app/Http/Controllers/AppDeployController.php): the
 * app's page. How it's built and run, its settings, deploying it again (the latest commit, a
 * given one, or from scratch), its deploys, its deploy hook and its scheduled commands.
 * Everything here works once the app has any deploy, a failed one too, so a first deploy that
 * didn't work can be fixed.
 *
 *   build        PUT    {workspace}/machines/{machine}/apps/{service}/build      workspace.apps.build         #[Audited]
 *   env          PUT    {workspace}/machines/{machine}/apps/{service}/env        workspace.apps.env           #[Audited]
 *   redeploy     POST   {workspace}/machines/{machine}/apps/{service}/redeploy   workspace.apps.redeploy      #[Audited]
 *   history      GET    {workspace}/machines/{machine}/apps/{service}/deploys    workspace.apps.deploys       #[NotAudited]
 *   job          GET    {workspace}/machines/{machine}/apps/{service}/jobs/{job} workspace.apps.job           #[NotAudited]
 *   storeHook    POST   {workspace}/machines/{machine}/apps/{service}/hook       workspace.apps.hook.store    #[Audited]
 *   destroyHook  DELETE {workspace}/machines/{machine}/apps/{service}/hook       workspace.apps.hook.destroy  #[Audited]
 *   schedules    PUT    {workspace}/machines/{machine}/apps/{service}/schedules  workspace.apps.schedules     #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { Carbon } from '@/server/laravel/carbon';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { DeploySource } from '@/server/models/DeploySource';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { ConsoleLock } from '@/server/support/ConsoleLock';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppCommits } from '@/server/support/Deploys/AppCommits';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { AppEdits } from '@/server/support/Deploys/AppEdits';
import { AppPage } from '@/server/support/Deploys/AppPage';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import { AppSchedules } from '@/server/support/Deploys/AppSchedules';
import { BuildSettings } from '@/server/support/Deploys/BuildSettings';
import { DeployFailure } from '@/server/support/Deploys/DeployFailure';
import { DeployHooks } from '@/server/support/Deploys/DeployHooks';
import { EnvFile } from '@/server/support/Deploys/EnvFile';
import { filled, isRecord, isRuntimeException, truthy } from '@/server/support/Deploys/php';
import type { Request } from '../Request';
import { abort, abortUnless, json, type JsonResponse } from '../responses';
import type { Handler } from '../types';

type Bag = Record<string, unknown>;

export const audit: ControllerAudit = {
    build: Audited,
    env: Audited,
    redeploy: Audited,
    history: NotAudited('Lists an app’s deploys; nothing changes'),
    job: NotAudited('Shows one of an app’s deploys or scheduled runs; nothing changes'),
    storeHook: Audited,
    destroyHook: Audited,
    schedules: Audited,
};

interface Target {
    workspace: Workspace;
    machine: Machine;
    service: string;
    spec: Bag;
}

/** The app's spec, after the usual checks. 404 unless it was deployed as an app (from code or an image) on this machine. */
async function target(req: Request): Promise<Target> {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = req.routeParameter<string>('service');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const spec = await AppDeploys.spec(machine, service);
    if (spec === null) abort(404, 'This app wasn’t deployed by ServerOS.');

    return { workspace, machine, service, spec: spec! };
}

export const build: Handler = async (req) => {
    const { workspace, machine, service, spec } = await target(req);
    const data = await req.validate(BuildSettings.rules(), BuildSettings.messages());

    const edit = await AppEdits.build(machine, service, spec, data);
    if (edit.changed.length === 0) {
        AuditContext.nothingChanged();

        return json({ changed: [], jobId: null, deploy: await AppPage.props(machine, service) });
    }

    return deploy(req, workspace, machine, service, edit.spec, { action: 'app.build', meta: { changed: edit.changed } }, false, { changed: edit.changed });
};

/**
 * Changes the app's settings and deploys it again with them: set and remove by name, a pasted
 * .env file (replace: true also removes what it leaves out), and env_flags for where each one
 * goes.
 */
export const env: Handler = async (req) => {
    const { workspace, machine, service, spec } = await target(req);
    const data = await req.validate(
        {
            set: ['sometimes', 'array', `max:${EnvFile.MAX_VARIABLES}`],
            'set.*': ['nullable', 'string', `max:${EnvFile.MAX_VALUE_BYTES}`],
            remove: ['sometimes', 'array', `max:${EnvFile.MAX_VARIABLES}`],
            'remove.*': ['string', 'max:128'],
            dotenv: ['sometimes', 'nullable', 'string', `max:${EnvFile.MAX_BYTES}`],
            replace: ['sometimes', 'boolean'],
            ...BuildSettings.flagRules(),
        },
        { 'set.*.max': 'A setting can be at most 64 KB.', 'dotenv.max': 'That’s more than 512 KB of settings. Paste fewer at a time.' },
    );

    let set: Record<string, string> = Object.fromEntries(Object.entries(asMap(data.set)).map(([k, v]) => [k, v === null || v === undefined ? '' : String(v)]));
    const remove = [...new Set(toList(data.remove).map((v) => String(v)))];
    const pasted = filled(data.dotenv ?? null);
    if (pasted) {
        const parsed = EnvFile.parse(String(data.dotenv));
        const errors = Object.values(parsed.errors);
        if (errors.length > 0) throw ValidationException.withMessages({ dotenv: [String(errors[0])] });
        set = { ...set, ...parsed.variables };
    }

    const flags = data.env_flags ?? [];
    const edit = await AppEdits.env(machine, service, spec, set, remove, isRecord(flags) || Array.isArray(flags) ? flags : [], pasted && truthy(data.replace ?? false));
    if (edit.changed.length === 0) {
        AuditContext.nothingChanged();

        return json({ changed: [], jobId: null, deploy: await AppPage.props(machine, service) });
    }

    return deploy(req, workspace, machine, service, edit.spec, { action: 'app.variables', meta: { names: edit.changed } }, false, { changed: edit.changed });
};

/**
 * Deploys the app again: by default the latest commit of its branch, or a given branch, tag or
 * commit, or what it runs now (latest: false). no_cache builds it from scratch. An image is
 * pulled again.
 */
export const redeploy: Handler = async (req) => {
    const found = await target(req);
    const { workspace, machine, service } = found;
    let spec = found.spec;
    const data = await req.validate({
        commit: ['sometimes', 'nullable', 'string', 'max:255'],
        latest: ['sometimes', 'boolean'],
        no_cache: ['sometimes', 'boolean'],
    });
    const settings = BuildSettings.fromSpec(spec);
    const noCache = truthy(data.no_cache ?? false);
    if (noCache && (!DaemonJobQueue.canDeployBuild(machine) || ![BuildSettings.RAILPACK, BuildSettings.DOCKERFILE, BuildSettings.TEMPLATE].includes(settings.method))) {
        throw ValidationException.withMessages({
            no_cache: [
                DaemonJobQueue.canDeployBuild(machine)
                    ? 'Only an app ServerOS builds can be built from scratch.'
                    : `${machine.name}’s daemon is too old to build from scratch. It updates itself, or run “sudo serverosd update” on the server.`,
            ],
        });
    }

    const repo = String(spec.repo ?? '');
    const fromGit = repo !== '' && !repo.includes('/api/deploy-sources/');
    const asked = typeof data.commit === 'string' && data.commit.trim() !== '' ? data.commit.trim() : null;
    if (!fromGit && asked !== null) {
        throw ValidationException.withMessages({
            commit: [AppDeploys.isImage(spec) ? 'An image has no commits: it’s pulled again as it is.' : 'Uploaded code has no branches or commits. Upload a new version instead.'],
        });
    }

    let ref: string | null = null;
    if (fromGit && (asked !== null || truthy(data.latest ?? true))) {
        const want = asked ?? AppDeploys.branch(machine, service);
        const reason = await DaemonJobQueue.make().unavailable(machine, 'deploy');
        if (reason !== null) return json({ error: reason }, 409);
        let resolved: { commit: string; ref: string | null };
        try {
            resolved = await AppCommits.make().resolve(machine, req.user<User>() as User, service, spec, want);
        } catch (e) {
            if (!isRuntimeException(e)) throw e;
            throw ValidationException.withMessages({ commit: [e.message] });
        }
        spec = { ...spec, commit: resolved.commit };
        ref = resolved.ref;
    } else if (fromGit) {
        spec = { ...spec, commit: await AppDeploys.liveCommit(machine, service, spec) };
    }

    return deploy(req, workspace, machine, service, spec, null, noCache, { commit: fromGit ? spec.commit : null, ref });
};

export const history: Handler = async (req) => {
    const { machine, service } = await target(req);
    const data = await req.validate({ before: ['sometimes', 'nullable', 'date'], limit: ['sometimes', 'integer', 'between:1,100'] });
    const limit = Math.trunc(Number(data.limit ?? 30));
    const before = data.before !== undefined && data.before !== null ? Carbon.parse(String(data.before)).format('Y-m-d H:i:s.u') : null;
    const jobs = await AppDeploys.history(machine, service, limit + 1, before);

    const deploys: Bag[] = [];
    for (const job of jobs.slice(0, limit)) deploys.push(await AppDeploys.row(job));

    return json({ deploys, more: jobs.length > limit });
};

export const job: Handler = async (req) => {
    const { machine, service } = await target(req);
    const id = req.routeParameter<string>('job');
    const record = await DaemonJob.query().where('machine_id', machine.id).whereKey(id).first();
    const schedules = AppSchedules.of(machine, service).map((s) => AppSchedules.TRIGGER + s.id);
    const ours =
        record !== null &&
        (([...DaemonJob.LONG_KINDS, 'scale'] as string[]).includes(record.kind) && record.service === service ? true : record.kind === 'service_exec' && schedules.includes(String(record.trigger ?? '')));
    abortUnless(ours, 404);

    const log = record!.log;

    return json({
        ...(await AppDeploys.row(record!)),
        log: Array.isArray(log) ? log : isRecord(log) ? Object.values(log) : [],
        error: record!.error ?? null,
        result: record!.kind === 'service_exec' ? (record!.result ?? null) : null,
        explanation: await DeployFailure.explain(record!),
    });
};

export const storeHook: Handler = async (req) => {
    const { workspace, machine, service, spec } = await target(req);
    if (String(spec.repo ?? '').includes('/api/deploy-sources/')) {
        throw ValidationException.withMessages({ hook: ['An app uploaded as a .zip has nothing for a hook to fetch. Upload new versions on its page.'] });
    }
    const existed = (await DeployHooks.of(machine, service)) !== null;
    const issued = await DeployHooks.issue(machine, service, req.user<User>() as User);
    await Activity.record(workspace, 'app.hook', service, machine, null, { made: !existed, regenerated: existed });

    return json({ url: issued.url, hook: await DeployHooks.props(machine, service) }, 201);
};

export const destroyHook: Handler = async (req) => {
    const { workspace, machine, service } = await target(req);
    const hook = await DeployHooks.of(machine, service);
    if (hook === null) {
        AuditContext.nothingChanged();
    } else {
        await hook.delete();
        await Activity.record(workspace, 'app.hook', service, machine, null, { revoked: true });
    }

    return json({ hook: await DeployHooks.props(machine, service) });
};

/**
 * Saves the app's scheduled commands. They run commands in its container as the person who
 * saves them, so this needs what the console needs: two-factor authentication on, and the
 * console unlocked.
 */
export const schedules: Handler = async (req) => {
    const { workspace, machine, service, spec } = await target(req);
    const data = await req.validate(AppSchedules.rules());
    const reason = AppSchedules.unavailable(spec);
    if (reason !== null) throw ValidationException.withMessages({ schedules: [reason] });
    const given = toList(data.schedules).filter(isRecord);
    // Each copy would run them.
    if (given.length > 0 && (await AppScaling.setting(machine, service)).mode !== 'off') {
        throw ValidationException.withMessages({
            schedules: [__('This app runs as several copies, and each would run its schedules. Turn off its scaling first, or move them to an app of their own.')],
        });
    }
    const user = req.user<User>() as User;
    const console = new ConsoleLock(req.session());
    if (given.length > 0 && (await console.requiresSetup(user))) return json({ error: 'Turn on two-factor authentication to schedule commands.', code: 'two_factor_required' }, 403);
    if (given.length > 0 && !(await console.isUnlocked(user))) return json({ error: 'Unlock the console with a two-factor code first.', code: 'console_locked' }, 423);

    const counts = await AppSchedules.save(machine, service, given, user);
    if (counts.added + counts.changed + counts.removed === 0) {
        AuditContext.nothingChanged();
    } else {
        await Activity.record(workspace, 'app.schedules', service, machine, null, Object.fromEntries(Object.entries(counts).filter(([, n]) => n !== 0)));
    }

    return json({ schedules: await AppSchedules.props(machine, service) });
};

/** Sends the edited spec, unless the app is deploying now. */
async function deploy(
    req: Request,
    workspace: Workspace,
    machine: Machine,
    service: string,
    spec: Bag,
    activity: { action: string; meta: Bag } | null = null,
    noCache = false,
    extra: Bag = {},
): Promise<JsonResponse> {
    const queue = DaemonJobQueue.make();
    const reason = await queue.unavailable(machine, 'deploy');
    if (reason !== null) return json({ error: reason }, 409);
    const busy = await AppDeploys.busy(machine, service);
    if (busy !== null) return json({ error: `${service} is deploying now. Wait for it to finish, or stop waiting on it first.`, jobId: busy.id }, 409);
    const repo = String(spec.repo ?? '');
    if (repo.includes('/api/deploy-sources/')) {
        const source = await DeploySource.fromRepoUrl(repo);
        if (source === null || source.workspace_id !== workspace.id || !source.usable()) {
            throw ValidationException.withMessages({ source: [`The code uploaded for ${service} has been cleared. Upload it again first.`] });
        }
    }

    let record: DaemonJob;
    try {
        record = await queue.deploy(machine, req.user<User>() as User, spec, { noCache });
    } catch (e) {
        if (!isRuntimeException(e)) throw e;
        return json({ error: e.message }, 503);
    }
    if (activity !== null) await Activity.record(workspace, activity.action, service, machine, null, activity.meta);

    return json({ ...extra, jobId: record.id, state: 'queued', deploy: await AppPage.props(machine, service) }, 202);
}

function toList(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    return isRecord(value) ? Object.values(value) : [];
}

function asMap(value: unknown): Bag {
    if (isRecord(value)) return value;
    return Array.isArray(value) ? { ...value } : {};
}
