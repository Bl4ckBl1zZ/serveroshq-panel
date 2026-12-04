/**
 * App\Http\Controllers\MachineReadmeController (app/Http/Controllers/MachineReadmeController.php):
 * having a machine's readme written again, and committing it to the workspace's code repository
 * beside the machine's file, in the workspace's pull request.
 */
import { Gate } from '@/server/auth/gate';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { transChoice } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { CodeGitHub } from '@/server/support/Code/CodeGitHub';
import { CodeRepository } from '@/server/support/Code/CodeRepository';
import { WorkspaceExport } from '@/server/support/Code/WorkspaceExport';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { MachineReadmes } from '@/server/support/Machines/Readme/MachineReadmes';
import { ReadmeFacts } from '@/server/support/Machines/Readme/ReadmeFacts';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import { abortUnless, type RedirectResponse } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    write: Audited,
    commit: Audited,
};

function fail(message: string): RedirectResponse {
    AuditContext.nothingChanged();
    Inertia.flash('toast', { type: 'error', message });

    return back();
}

export const write: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    if (machine.inventory === null || machine.inventory === undefined) {
        return fail(ReadmeFacts.t('ServerOS hasn’t looked around :machine yet. The readme is written after its first scan.', { machine: machine.name }));
    }
    const key = MachineReadmes.writeKey(machine);
    if (await RateLimiter.tooManyAttempts(key, MachineReadmes.WRITES_PER_HOUR)) {
        const minutes = Math.max(1, Math.ceil((await RateLimiter.availableIn(key)) / 60));

        return fail(
            transChoice(
                'The readme was written again a few times this hour. You can ask again in :count minute.|The readme was written again a few times this hour. You can ask again in :count minutes.',
                minutes,
                { count: String(minutes) },
            ),
        );
    }
    await RateLimiter.hit(key, 3600);

    await MachineReadmes.queue(machine, true);
    await Activity.record(workspace, 'machine.readme_write', machine.name, machine, req.user<User>());

    return back();
};

export const commit: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const user = req.user<User>()!;
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.forUser(user).authorize('manageMachines', workspace);

    const repository = CodeRepository.of(workspace);
    if (repository === null) return fail(ReadmeFacts.t('Pick a repository for your workspace’s code first.'));
    const github = GitHubApp.make();
    const token = await github.writeTokenFor(workspace, repository.owner, repository.name);
    if (token === null) {
        return fail(ReadmeFacts.t('ServerOS’s GitHub App can’t write to :repo. Check what it can reach in Settings › GitHub.', { repo: repository.repo }));
    }
    const page = await new MachineReadmes().page(machine, user);
    if (typeof page.markdown !== 'string') return fail(ReadmeFacts.t('The readme is still being written. Try again in a moment.'));

    const file = WorkspaceExport.fileName(machine.name) + '.md';
    const path = CodeRepository.path(repository.folder, 'machines/' + file);
    let result: Awaited<ReturnType<GitHubApp['syncPullRequest']>>;
    try {
        result = await github.syncPullRequest(
            token,
            repository.owner,
            repository.name,
            repository.branch,
            { [path]: page.markdown },
            null,
            `Add ${machine.name}’s readme from ServerOS`,
            `${workspace.name} as code`,
            [`ServerOS wrote ${workspace.name} out as files from what it runs now. This adds ${path}, the readme of ${machine.name}.`, '', 'Merging this changes nothing on your servers.'].join(
                '\n',
            ),
        );
    } catch (e) {
        if (e instanceof RuntimeException) return fail(e.message);
        throw e;
    }
    await CodeGitHub.forget(workspace, repository);

    if (result.number === null || result.url === null) {
        AuditContext.nothingChanged();
        Inertia.flash('toast', { type: 'info', message: ReadmeFacts.t(':repo already has :file on :branch.', { repo: repository.repo, file, branch: result.base }) });

        return back();
    }
    await workspace.forceFill({ code_repository: { ...((workspace.code_repository ?? {}) as Record<string, unknown>), pull: { number: result.number, url: result.url } } }).save();
    if (result.state === 'current') {
        AuditContext.nothingChanged();
        Inertia.flash('toast', { type: 'info', message: ReadmeFacts.t('Pull request #:number already has :file.', { number: String(result.number), file }) });

        return back();
    }

    await Activity.record(workspace, 'github.machine_readme', repository.repo, machine, user, { number: result.number, url: result.url, file: path });
    Inertia.flash('toast', {
        type: 'success',
        message:
            result.state === 'updated'
                ? ReadmeFacts.t('Added :file to pull request #:number on :repo.', { file, number: String(result.number), repo: repository.repo })
                : ReadmeFacts.t('Opened pull request #:number on :repo with :file.', { number: String(result.number), repo: repository.repo, file }),
    });

    return back();
};
