/**
 * App\Http\Controllers\SlackLinkController (app/Http/Controllers/SlackLinkController.php):
 * the one-time page that links a Slack user to whoever opens it while signed in.
 *
 *   show   GET   {workspace}/integrations/{integration}/slack/link/{token}  workspace.integrations.slack.link  (workspace/SlackLink)
 *   store  POST  {workspace}/integrations/{integration}/slack/link/{token}  workspace.integrations.slack.link.store
 */
import { createHash } from 'node:crypto';
import { __ } from '@/server/laravel/translator';
import { ChatIdentity } from '@/server/models/ChatIdentity';
import type { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { SlackChat } from '@/server/support/Integrations/Slack/SlackChat';
import { SlackPeople } from '@/server/support/Integrations/Slack/SlackPeople';
import { Inertia, inertia } from '../inertia';
import { redirect } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited };

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

function own(workspace: Workspace, integration: Integration): void {
    abortUnless(integration.workspace_id === workspace.id && integration.provider === 'slack', 404);
}

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    const token = String(req.routeParameter<string>('token'));
    own(workspace, integration);
    const user = req.user<User>()!;
    const pending = await SlackPeople.pending(token);
    const done = req.session().get('slack-linked') === sha256(token);
    const mine = await ChatIdentity.query().where('workspace_id', workspace.id).where('chat', SlackChat.CHAT).where('user_id', user.id).first();

    return inertia('workspace/SlackLink', {
        workspace: { name: workspace.name, slug: workspace.slug },
        integration: { id: integration.id, label: integration.label, team: integration.meta?.team ?? integration.label },
        token,
        state: done ? 'done' : pending === null || pending.integration !== integration.id ? 'expired' : 'ready',
        slack: pending === null ? (done && mine !== null ? { name: mine.external_name } : null) : { name: pending.name },
        viewer: { name: user.name, email: user.email },
        replaces: pending !== null && mine !== null && mine.external_id !== pending.user ? mine.external_name : null,
    });
};

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    const token = String(req.routeParameter<string>('token'));
    own(workspace, integration);
    const pending = await SlackPeople.pending(token);
    const back = workspace.url('/integrations/' + integration.id + '/slack/link/' + token);
    if (pending === null || pending.integration !== integration.id || (await SlackPeople.redeem(token)) === null) {
        Inertia.flash('toast', { type: 'error', message: __('That link has run out or was used already. Press the button in Slack again for a new one.') });
        AuditContext.nothingChanged();

        return redirect().away(back);
    }

    await SlackPeople.link(integration, req.user<User>()!, pending.user, pending.name, 'link');
    req.session().put('slack-linked', sha256(token));

    return redirect().away(back);
};
