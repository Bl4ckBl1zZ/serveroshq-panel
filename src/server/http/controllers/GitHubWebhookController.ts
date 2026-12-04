/**
 * App\Http\Controllers\GitHubWebhookController (app/Http/Controllers/GitHubWebhookController.php):
 * what the GitHub App sends. A push starts the git.push workflows that watch that branch and
 * deploys the apps set to deploy each push; a pull request opens, updates or closes previews.
 *
 *   __invoke  POST api/github/webhook  github.webhook
 */
import { Carbon } from '@/server/laravel/carbon';
import { app } from '@/server/laravel/container';
import { report } from '@/server/log';
import { Activity } from '@/server/models/Activity';
import { GitHubInstallation } from '@/server/models/GitHubInstallation';
import { Project } from '@/server/models/Project';
import { Workflow } from '@/server/models/Workflow';
import type { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { DeployOnPush } from '@/server/support/Deploys/DeployOnPush';
import { int, isRecord } from '@/server/support/Deploys/php';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { Previews } from '@/server/support/Projects/Previews';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import type { Request } from '../Request';
import { json, type JsonResponse } from '../responses';
import type { Handler } from '../types';

type Bag = Record<string, unknown>;

interface Push {
    repo: string;
    branch: string;
    commit: string;
    message: string;
    pusher: string;
    url: string;
    pushed_at: number | null;
}

const str = (value: unknown): string => (value === null || value === undefined || value === false ? '' : value === true ? '1' : typeof value === 'object' ? 'Array' : String(value));

/** str($value)->before("\n")->limit(120) */
function firstLine(value: string): string {
    const line = value.split('\n')[0];
    const chars = [...line];

    return chars.length <= 120 ? line : chars.slice(0, 120).join('').trimEnd() + '...';
}

export const __invoke: Handler = async (req) => {
    if (!(await GitHubApp.signed(req.getContentBytes(), req.header('X-Hub-Signature-256')))) return json({ error: 'Bad signature.' }, 401);
    if (req.header('X-GitHub-Event') === 'pull_request') return pullRequest(req);
    if (req.header('X-GitHub-Event') !== 'push') return json({ ignored: true });

    const installation = int(req.input('installation.id'));
    const repo = str(req.input('repository.full_name'));
    const ref = str(req.input('ref'));
    const commit = str(req.input('after'));
    if (installation === 0 || repo === '' || !ref.startsWith('refs/heads/') || req.boolean('deleted') || !/^[0-9a-f]{40}$/.test(commit)) {
        return json({ ignored: true });
    }
    const branch = ref.slice('refs/heads/'.length);
    const message = firstLine(str(req.input('head_commit.message')));
    const data: Push = {
        repo,
        branch,
        commit,
        message,
        pusher: str(req.input('pusher.name')),
        url: str(req.input('head_commit.url')),
        pushed_at: pushedAt(req.input('repository.pushed_at')),
    };

    const workspaces = await workspacesOf(installation, int(req.input('repository.id')));
    const workflows =
        workspaces.length === 0
            ? []
            : (await Workflow.query().with('workspace').whereIn('workspace_id', workspaces).where('enabled', true).where('trigger', 'git.push').get()).filter((workflow) => {
                  const rules = workflow.triggerRules();

                  return str(rules.repo).trim().toLowerCase() === repo.toLowerCase() && (str(rules.branch ?? '') || 'main') === branch;
              });

    let started = 0;
    let skipped = 0;
    const engine = app.make<WorkflowEngine>('App\\Support\\Workflows\\WorkflowEngine', () => new WorkflowEngine());
    for (const workflow of workflows) {
        const stale = await staleFor(workflow, data);
        if (stale !== null) {
            await Activity.system(await workflow.related<Workspace>('workspace'), 'workflow.skipped', String(workflow.name), null, { reason: stale, repo, branch, commit: commit.slice(0, 7) });
            skipped++;
            continue;
        }
        const summary = `Push to ${branch} of ${repo}: ${commit.slice(0, 7)}${message !== '' ? ` ${message}` : ''}`;
        if ((await engine.start(workflow, 'git.push', summary, { ...data })) !== null) started++;
    }

    const deploys = await DeployOnPush.handle(workspaces, repo, branch, commit);

    return json({ started, skipped, deploys: deploys.started, deploysSkipped: deploys.skipped }, 202);
};

async function workspacesOf(installation: number, repository: number): Promise<number[]> {
    return (await GitHubInstallation.query().where('installation_id', installation).get()).filter((link) => link.allows(repository)).map((link) => link.workspace_id);
}

async function staleFor(workflow: Workflow, push: Push): Promise<string | null> {
    const runs: WorkflowRun[] = await workflow.runs().latest('id').limit(100).get();
    for (const run of runs) {
        const trigger = isRecord(run.trigger) ? (run.trigger as Bag) : {};
        const seen = isRecord(trigger.data) ? trigger.data : {};
        if ((trigger.kind ?? null) !== 'git.push' || str(seen.repo).toLowerCase() !== push.repo.toLowerCase() || str(seen.branch) !== push.branch) continue;
        const seenAt = typeof seen.pushed_at === 'number' && Number.isInteger(seen.pushed_at) ? seen.pushed_at : null;
        if (seenAt !== null && push.pushed_at !== null && seenAt > push.pushed_at) return 'late';
        if (str(seen.commit).toLowerCase() === push.commit.toLowerCase() && (seenAt === null || push.pushed_at === null || seenAt >= push.pushed_at)) return 'repeat';
    }

    return null;
}

function pushedAt(value: unknown): number | null {
    if (typeof value === 'number') return Math.trunc(value);
    if (typeof value === 'string' && /^\d+$/.test(value)) return parseInt(value, 10);
    if (typeof value === 'string' && value !== '') {
        try {
            const at = Carbon.parse(value);
            return Number.isNaN(at.getTime()) ? null : at.getTimestamp();
        } catch {
            return null;
        }
    }

    return null;
}

async function pullRequest(req: Request): Promise<JsonResponse> {
    const installation = int(req.input('installation.id'));
    const repo = str(req.input('repository.full_name')).toLowerCase();
    const action = str(req.input('action'));
    const number = int(req.input('pull_request.number'));
    const head = str(req.input('pull_request.head.sha'));
    const fromFork = str(req.input('pull_request.head.repo.full_name')).toLowerCase() !== repo;
    if (installation === 0 || repo === '' || number < 1 || !/^[0-9a-f]{40}$/.test(head) || !['opened', 'reopened', 'synchronize', 'closed'].includes(action)) {
        return json({ ignored: true });
    }
    if (fromFork && action !== 'closed') return json({ ignored: 'fork' });

    const workspaces = await workspacesOf(installation, int(req.input('repository.id')));
    const projects =
        workspaces.length === 0
            ? []
            : (await Project.query().with('workspace').whereIn('workspace_id', workspaces).whereNotNull('previews').get()).filter(
                  (project) => Previews.settings(project).repo.toLowerCase() === repo && (action === 'closed' || Previews.settings(project).enabled),
              );

    const previews = Previews.make();
    for (const project of projects) {
        try {
            if (action === 'opened' || action === 'reopened') await previews.opened(project, number, head);
            else if (action === 'synchronize') await previews.updated(project, number, head);
            else await previews.closed(project, number);
        } catch (e) {
            report(e);
        }
    }

    return json({ projects: projects.length }, 202);
}
