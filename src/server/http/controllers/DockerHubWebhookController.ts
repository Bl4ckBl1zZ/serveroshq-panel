/**
 * App\Http\Controllers\DockerHubWebhookController: pushes from the webhooks people add to
 * their Docker Hub repositories. Docker Hub signs nothing, so each app's address carries
 * its own secret.
 */
import { DockerHubApp } from '@/server/models/DockerHubApp';
import { NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DockerHubApps } from '@/server/support/Integrations/DockerHub/DockerHubApps';
import { json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { __invoke: NotAudited('A webhook from Docker Hub; the redeploy it starts is recorded') };

export const __invoke: Handler = async (req) => {
    const row = await DockerHubApp.forToken(String(req.routeParameter<string>('token')));
    if (row === null) return json({ error: 'Unknown webhook address.' }, 404);

    const body = req.json<unknown>();
    const [status, out] = await DockerHubApps.make().receive(row, body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {});

    return json(out, status);
};
