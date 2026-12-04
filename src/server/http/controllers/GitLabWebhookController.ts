/**
 * App\Http\Controllers\GitLabWebhookController: pushes from the webhooks ServerOS added to
 * GitLab projects. Each webhook has its own address and secret, which GitLab sends back as
 * X-Gitlab-Token.
 *
 *   __invoke  POST api/gitlab/webhook/{hook}  gitlab.webhook
 */
import { timingSafeEqual } from 'node:crypto';
import { now } from '@/server/laravel/clock';
import { GitLabProjectHook } from '@/server/models/GitLabProjectHook';
import type { Integration } from '@/server/models/Integration';
import { NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DeployOnPush } from '@/server/support/Deploys/DeployOnPush';
import { GitLabRepositories } from '@/server/support/Integrations/GitLab/GitLabRepositories';
import { json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { __invoke: NotAudited('A push from GitLab; the deploys it starts are recorded') };

function hashEquals(known: string, given: string): boolean {
    const a = Buffer.from(known);
    const b = Buffer.from(given);

    return a.length === b.length && timingSafeEqual(a, b);
}

const scalar = (value: unknown): string => (value === null || value === undefined || value === false ? '' : value === true ? '1' : typeof value === 'object' ? 'Array' : String(value));

export const __invoke: Handler = async (req) => {
    const row = await GitLabProjectHook.query().where('uuid', req.routeParameter<string>('hook')).with('integration').first();
    const token = req.header('X-Gitlab-Token');
    if (row === null || typeof token !== 'string' || token === '' || !hashEquals(row.secret, token)) {
        return json({ error: 'Bad token.' }, 401);
    }
    if (req.header('X-Gitlab-Event') !== 'Push Hook' || req.input('object_kind') !== 'push') {
        return json({ ignored: true });
    }

    const ref = scalar(req.input('ref'));
    const commit = scalar(req.input('after')).toLowerCase();
    const project = Math.trunc(Number(req.input('project.id', req.input('project_id')) ?? 0)) || 0;
    if (!ref.startsWith('refs/heads/') || !/^[0-9a-f]{40}$/.test(commit) || commit === '0'.repeat(40) || project !== row.project_id) {
        return json({ ignored: true });
    }
    const branch = ref.slice('refs/heads/'.length);
    await row.forceFill({ last_push_at: now() }).save();

    const integration = (await row.related<Integration>('integration'))!;
    const instance = GitLabRepositories.instanceOf(integration);
    const path = row.project.toLowerCase();
    const deploys = await DeployOnPush.handle([integration.workspace_id], path, branch, commit, (url: string | null) => GitLabRepositories.pathOn(instance, url) === path);

    return json({ deploys: deploys.started, deploysSkipped: deploys.skipped }, 202);
};
