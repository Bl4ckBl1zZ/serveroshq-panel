/**
 * App\Http\Controllers\WorkspaceCodeController (app/Http/Controllers/WorkspaceCodeController.php):
 * the "Workspace as code" screens: the files, setting up code for a project, reviewing pull
 * requests that change them, a zip of them, where they go and the pull request that sends them.
 */
import { Gate } from '@/server/auth/gate';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { CodeGitHub } from '@/server/support/Code/CodeGitHub';
import { CodeRepository } from '@/server/support/Code/CodeRepository';
import { CodeScreens } from '@/server/support/Code/CodeScreens';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DeployOnPush } from '@/server/support/Deploys/DeployOnPush';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { ZipWriter } from '@/server/support/SupportBundle/ZipWriter';
import { Inertia, inertia } from '../inertia';
import { back } from '../redirect';
import { download as downloadResponse, type RedirectResponse } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    repository: Audited,
    pullRequest: Audited,
};

/** CodeRepository's patterns as PHP writes them, for `regex:` rules. */
const REPO_PATTERN_PHP = '/^([A-Za-z0-9-]{1,39})\\/([A-Za-z0-9._-]{1,100})$/';
const FOLDER_PATTERN_PHP = '/^[A-Za-z0-9_-][A-Za-z0-9._-]*(\\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/';

export const index: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');

    return inertia('workspace/code/WorkspaceCode', {
        workspace: await workspace.toPageProps(),
        ...(await CodeScreens.index(workspace, req.user<User>()!)),
    });
};

export const setup: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');

    return inertia('workspace/code/SetUpCode', {
        workspace: await workspace.toPageProps(),
        ...(await CodeScreens.setup(workspace, req.string('project') || null)),
    });
};

export const changes: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const number = req.integer('pull');

    return inertia('workspace/code/ReviewChanges', {
        workspace: await workspace.toPageProps(),
        ...(await CodeScreens.review(workspace, req.user<User>()!, number > 0 ? number : null)),
    });
};

/** The files the Code page shows, as a zip named after the workspace. */
export const download: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const zip = new ZipWriter();
    for (const file of (await CodeScreens.export(workspace)).files) {
        zip.addFromString(`${workspace.slug}/${file.path}`, file.lines.join('\n') + '\n');
    }

    return downloadResponse(new Uint8Array(zip.toBuffer()), `${workspace.slug}.zip`, { 'content-type': 'application/zip' });
};

/** Where the workspace's code goes: a repository its GitHub App reaches, a branch and a folder. */
export const repository: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.forUser(req.user<User>()).authorize('manageMachines', workspace);
    const given = req.input('folder', '');
    req.merge({ folder: CodeRepository.folder(given === null || given === undefined ? '' : String(given)) });
    const data = await req.validate({
        repo: ['required', 'string', 'max:140', `regex:${REPO_PATTERN_PHP}`],
        branch: ['nullable', 'string', 'max:200', `regex:${DeployOnPush.BRANCH_PATTERN_PHP}`],
        folder: ['nullable', 'string', 'max:200', `regex:${FOLDER_PATTERN_PHP}`],
    });

    const found = (await GitHubApp.make().repositoriesFor(workspace)).find((candidate) => candidate.name.toLowerCase() === String(data.repo).toLowerCase());
    if (found === undefined) {
        throw ValidationException.withMessages({ repo: __('Pick one of the repositories ServerOS’s GitHub App can reach.') });
    }
    const branch = String(data.branch ?? '') || CodeRepository.BRANCH;
    if (found.branch !== '' && found.branch.toLowerCase() === branch.toLowerCase()) {
        throw ValidationException.withMessages({
            branch: __(':branch is the default branch of :repo. Pick another branch, so the files go in through a pull request.', { branch, repo: found.name }),
        });
    }
    const folder = String(data.folder ?? '');

    const before = CodeRepository.of(workspace);
    const same = before !== null && before.repo.toLowerCase() === found.name.toLowerCase() && before.branch === branch;
    if (same && before.folder === folder) {
        AuditContext.nothingChanged();

        return back();
    }

    const current = (workspace.code_repository ?? {}) as Record<string, unknown>;
    const setting: Record<string, unknown> = { repo: found.name, branch, folder, private: found.private };
    const pull = same ? (current.pull ?? null) : null;
    if (pull !== null) setting.pull = pull;
    await workspace.forceFill({ code_repository: setting }).save();
    await Activity.record(workspace, 'github.code_repository', found.name, null, null, { branch, folder });
    Inertia.flash('toast', { type: 'success', message: __('Your workspace’s code goes to :repo now.', { repo: found.name }) });

    return back();
};

/** Sends the files to the code repository's branch and opens a pull request, or updates the open one. */
export const pullRequest: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.forUser(req.user<User>()).authorize('manageMachines', workspace);
    const fail = (message: string): RedirectResponse => {
        AuditContext.nothingChanged();
        Inertia.flash('toast', { type: 'error', message });

        return back();
    };

    const repository = CodeRepository.of(workspace);
    if (repository === null) return fail(__('Pick a repository for your workspace’s code first.'));
    const github = GitHubApp.make();
    const token = await github.writeTokenFor(workspace, repository.owner, repository.name);
    if (token === null) {
        return fail(__('ServerOS’s GitHub App can’t write to :repo. Check what it can reach in Settings › GitHub.', { repo: repository.repo }));
    }

    const exported = await CodeScreens.export(workspace);
    const files: Record<string, string> = {};
    for (const file of exported.files) files[CodeRepository.path(repository.folder, file.path)] = file.lines.join('\n') + '\n';
    const where = repository.folder === '' ? 'the root of the repository' : `${repository.folder}/`;
    let result: Awaited<ReturnType<GitHubApp['syncPullRequest']>>;
    try {
        result = await github.syncPullRequest(
            token,
            repository.owner,
            repository.name,
            repository.branch,
            files,
            CodeRepository.prune(repository.folder),
            `Write ${workspace.name} as code from ServerOS`,
            `${workspace.name} as code`,
            [
                `ServerOS wrote ${workspace.name} out as files from what it runs now: ${exported.machines} machines, ${exported.services} services and ${exported.monitors} monitors, in ${where}.`,
                '',
                'Secrets are written as references, never their values. Merging this changes nothing on your servers.',
            ].join('\n'),
        );
    } catch (e) {
        if (e instanceof RuntimeException) return fail(e.message);
        throw e;
    }
    await CodeGitHub.forget(workspace, repository);

    if (result.number === null || result.url === null) {
        AuditContext.nothingChanged();
        Inertia.flash('toast', { type: 'info', message: __(':repo already has these files on :branch, so there’s nothing to open.', { repo: repository.repo, branch: result.base }) });

        return back();
    }

    await workspace.forceFill({ code_repository: { ...((workspace.code_repository ?? {}) as Record<string, unknown>), pull: { number: result.number, url: result.url } } }).save();
    if (result.state === 'current') {
        AuditContext.nothingChanged();
        Inertia.flash('toast', { type: 'info', message: __('Pull request #:number already has these files.', { number: String(result.number) }) });

        return back();
    }

    await Activity.record(workspace, 'github.code_pull_request', repository.repo, null, null, { number: result.number, url: result.url, updated: result.state === 'updated' });
    Inertia.flash('toast', {
        type: 'success',
        message:
            result.state === 'updated'
                ? __('Updated pull request #:number on :repo.', { number: String(result.number), repo: repository.repo })
                : __('Opened pull request #:number on :repo.', { number: String(result.number), repo: repository.repo }),
    });

    return back();
};
