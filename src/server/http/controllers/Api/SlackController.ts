/**
 * App\Http\Controllers\Api\SlackController (app/Http/Controllers/Api/SlackController.php):
 * what Slack sends the panel's app. Both answer at once and do the work after the
 * response (HandleSlackRequest), since Slack wants an answer within three seconds.
 *
 *   interactivity  POST  api/slack/interactivity  slack.interactivity
 *   commands       POST  api/slack/commands       slack.commands
 */
import { HandleSlackRequest } from '@/server/jobs/HandleSlackRequest';
import type { ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { SlackApp } from '@/server/support/Integrations/Slack/SlackApp';
import { SlackRequests } from '@/server/support/Integrations/Slack/SlackRequests';
import { SlackSignature } from '@/server/support/Integrations/Slack/SlackSignature';
import type { Request } from '../../Request';
import { abortUnless, json, response } from '../../responses';
import type { Handler } from '../../types';

export const audit: ControllerAudit = {};

function verify(req: Request): void {
    abortUnless(SlackApp.configured(), 404);
    abortUnless(SlackSignature.valid(req, SlackApp.signingSecret()), 401, 'The request isn’t signed by Slack, or it’s too old.');
}

export const interactivity: Handler = async (req) => {
    verify(req);
    let payload: unknown = null;
    try {
        payload = JSON.parse(String(req.input('payload') ?? ''));
    } catch {
        payload = null;
    }
    if (payload !== null && typeof payload === 'object' && (payload as Record<string, unknown>).type === 'block_actions') {
        await HandleSlackRequest.dispatchAfterResponse(HandleSlackRequest.INTERACTION, payload as Record<string, unknown>);
    }

    return response('', 200);
};

export const commands: Handler = async (req) => {
    verify(req);
    const only = req.only(['team_id', 'channel_id', 'user_id', 'user_name', 'command', 'text', 'response_url']);
    const fields: Record<string, string> = {};
    for (const [key, value] of Object.entries(only)) {
        fields[key] = typeof value === 'string' ? value : typeof value === 'number' ? String(value) : typeof value === 'boolean' ? (value ? '1' : '') : '';
    }
    if (['', 'help'].includes((fields.text ?? '').trim().toLowerCase())) {
        return json(SlackRequests.help());
    }
    await HandleSlackRequest.dispatchAfterResponse(HandleSlackRequest.COMMAND, fields);

    return response('', 200);
};
