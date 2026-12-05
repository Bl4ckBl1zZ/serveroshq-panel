/**
 * App\Http\Controllers\DeployKeyController (app/Http/Controllers/DeployKeyController.php): a
 * private repository on any git host: the machine makes a deploy key for the app, the person
 * adds it to the repository, and the machine asks the repository which commit a branch is at.
 *
 *   key      POST {workspace}/machines/{machine}/deploy/key        workspace.machines.deploy.key      #[Audited]
 *   resolve  POST {workspace}/machines/{machine}/deploy/resolve    workspace.machines.deploy.resolve  #[Audited]
 *   inspect  POST {workspace}/machines/{machine}/deploy/inspect    workspace.machines.deploy.inspect  #[Audited]
 *   show     GET  {workspace}/machines/{machine}/deploy/jobs/{job} workspace.machines.deploy.job      #[NotAudited]
 */
import { Gate } from '@/server/auth/gate';
import { config } from '@/server/laravel/config';
import { Activity } from '@/server/models/Activity';
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { GitRemote } from '@/server/support/Deploys/GitRemote';
import { blank, isRecord, pregMatch } from '@/server/support/Deploys/php';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { RepositoryDetector } from '@/server/support/ServiceTemplates/RepositoryDetector';
import type { Request } from '../Request';
import { abortUnless, json, type JsonResponse } from '../responses';
import type { Handler } from '../types';

type Bag = Record<string, unknown>;

export const audit: ControllerAudit = {
    key: Audited,
    resolve: Audited,
    inspect: Audited,
    show: NotAudited('Reads how a key, ref or inspect job went; nothing changes'),
};

export const key: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorizeMachine(workspace, machine);
    const data = await req.validate({ service: ['required', 'string', 'max:63', `regex:${DeployRequest.SERVICE_PATTERN}`] });
    const service = String(data.service);

    const response = await run(req, machine, 'deploy_key', { type: 'deploy_key', service }, service);
    if (response.status === 200) {
        await Activity.record(workspace, 'app.deploy_key', service, machine);
    } else {
        AuditContext.nothingChanged();
    }

    return response;
};

export const resolve: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorizeMachine(workspace, machine);
    const data = await req.validate(
        {
            service: ['required', 'string', 'max:63', `regex:${DeployRequest.SERVICE_PATTERN}`],
            repo: ['required', 'string', 'max:500', `regex:${GitRemote.SSH_PATTERN}`, 'not_regex:/\\.\\./'],
            ref: ['nullable', 'string', 'max:200', `regex:${GitRemote.REF_PATTERN}`],
        },
        { 'repo.regex': 'Use the repository’s SSH address, like git@gitlab.com:you/app.git.', 'ref.regex': 'That isn’t a branch or tag name.' },
    );

    if (!DaemonJobQueue.canResolveRef(machine)) {
        return json({ errors: { repo: [`${machine.name}’s daemon is too old to deploy from other git hosts. It updates itself, or run “sudo serverosd update” on the server.`] } }, 422);
    }

    // Only asks the repository which commit a branch is at.
    AuditContext.nothingChanged();
    const job = withoutEmpty({ type: 'resolve_ref', service: data.service, repo: data.repo, ref: data.ref ?? null });

    return run(req, machine, 'resolve_ref', job, String(data.service));
};

/**
 * What a repository on any git host is: the machine fetches it and lists its files, and the
 * panel reads them as it reads a GitHub repository. Needs a newer daemon.
 */
export const inspect: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorizeMachine(workspace, machine);
    const data = await req.validate(
        {
            repository: ['required', 'string', 'max:500'],
            ref: ['nullable', 'string', 'max:200', `regex:${GitRemote.REF_PATTERN}`],
            base_dir: ['nullable', 'string', 'max:200', `regex:${RepositoryDetector.BASE_DIR_PATTERN}`],
            service: ['nullable', 'string', 'max:63', `regex:${DeployRequest.SERVICE_PATTERN}`],
        },
        { 'ref.regex': 'That isn’t a branch or tag name.', 'base_dir.regex': 'Give a folder in the repository, like apps/web.' },
    );

    if (!DaemonJobQueue.canDeployBuild(machine)) {
        return json(
            { message: 'Update the daemon.', errors: { repository: [`${machine.name}’s daemon is too old to read repositories on other hosts. It updates itself, or run “sudo serverosd update” on the server.`] } },
            422,
        );
    }
    const [repo, linkRef, linkBaseDir] = GitRemote.link(String(data.repository).trim());
    if ((data.ref ?? null) === null && linkRef !== null && !pregMatch(GitRemote.REF_PATTERN, linkRef)) {
        return json({ message: 'That isn’t a branch or tag name.', errors: { ref: ['That isn’t a branch or tag name.'] } }, 422);
    }
    const ref = (data.ref ?? null) !== null ? data.ref : linkRef;
    const baseDir = data.base_dir !== undefined && data.base_dir !== null ? String(data.base_dir).replace(/^\/+|\/+$/g, '') : linkBaseDir;
    if (GitRemote.isSsh(repo)) {
        if (blank(data.service ?? null)) {
            return json({ message: 'Name the app first.', errors: { service: ['Name the app first: an SSH repository is read with its deploy key.'] } }, 422);
        }
    } else {
        DeployRequest.assertPublicRepo(repo);
    }

    // Only reads the repository.
    AuditContext.nothingChanged();
    const job = withoutEmpty({ type: 'repo_inspect', service: data.service ?? null, repo, ref, base_dir: baseDir });

    return run(req, machine, 'repo_inspect', job, (data.service ?? null) as string | null, 180);
};

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const job = req.routeParameter<DaemonJob>('job');
    await authorizeMachine(workspace, machine);
    abortUnless(job.machine_id === machine.id && ['deploy_key', 'resolve_ref', 'repo_inspect'].includes(job.kind), 404);

    return json(await answer(job));
};

async function run(req: Request, machine: Machine, kind: string, job: Bag, service: string | null, timeout = 60): Promise<JsonResponse> {
    const queue = DaemonJobQueue.make();
    const reason = await queue.unavailable(machine, 'deploy');
    if (reason !== null) return json({ error: reason }, 409);

    let record: DaemonJob;
    try {
        record = await queue.queue(machine, req.user<User>() as User, kind, job, service, timeout);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        return json({ error: e.message }, 503);
    }

    // Long enough for ssh-keygen or one ls-remote; the dialog asks again after.
    const deadline = Date.now() + Math.trunc(Number(config('daemon.short_job_wait_secs', 20) ?? 0)) * 1000;
    while (['queued', 'running'].includes(record.state) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        await record.refresh();
    }

    return json(await answer(record));
}

async function answer(job: DaemonJob): Promise<Bag> {
    const out: Bag = { jobId: job.id, state: job.isStale() ? 'stale' : job.state };
    const result = isRecord(job.result) ? (job.result as Bag) : {};
    if (job.state === 'succeeded' && job.kind === 'repo_inspect') {
        out.detection = await detection(job, result);
    } else if (job.state === 'succeeded') {
        if (typeof result.public_key === 'string') out.publicKey = result.public_key;
        if (typeof result.commit === 'string' && pregMatch(DeployRequest.COMMIT_PATTERN, result.commit)) {
            out.commit = result.commit.toLowerCase();
            out.ref = typeof result.ref === 'string' ? result.ref : null;
        }
    } else if (!['queued', 'running'].includes(job.state)) {
        const error = isRecord(job.error) ? (job.error as Bag) : {};
        out.error = typeof error.message === 'string' ? error.message : 'The machine couldn’t do it.';
        if (typeof error.next_step === 'string') out.nextStep = error.next_step;
    }

    return out;
}

/** The detection, worked out once from the files the machine sent and kept instead of them. */
async function detection(job: DaemonJob, result: Bag): Promise<Bag> {
    if (isRecord(result.detection)) return result.detection;
    const command = isRecord(job.command) ? (job.command as Bag) : {};
    const spec = isRecord(command.job) ? command.job : {};
    const found = RepositoryDetector.make().fromInspect(result, String(spec.repo ?? ''), typeof spec.base_dir === 'string' ? spec.base_dir : null);
    await job.forceFill({ result: { commit: found.commit, detection: found } }).saveQuietly();

    return found;
}

async function authorizeMachine(workspace: Workspace, machine: Machine): Promise<void> {
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
}

function withoutEmpty(job: Bag): Bag {
    return Object.fromEntries(Object.entries(job).filter(([, v]) => v !== null && v !== undefined && v !== ''));
}
