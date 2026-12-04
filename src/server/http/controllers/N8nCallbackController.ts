/**
 * App\Http\Controllers\N8nCallbackController: where an n8n workflow POSTs when it's done,
 * for a "Run an n8n workflow" step that waits for a callback. The URL is made for one step
 * of one run (an HMAC of both and when the step started), so nothing about it is stored and
 * it stops working once the step has finished.
 *
 *   __invoke  POST api/n8n/callback/{run}/{node}/{token}  n8n.callback
 */
import { timingSafeEqual } from 'node:crypto';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import { NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { N8nStep } from '@/server/support/Integrations/N8n/N8nStep';
import { json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { __invoke: NotAudited('n8n reporting back to a running workflow step; the run keeps its own log') };

function hashEquals(known: string, given: string): boolean {
    const a = Buffer.from(known);
    const b = Buffer.from(given);

    return a.length === b.length && timingSafeEqual(a, b);
}

export const __invoke: Handler = async (req) => {
    const run = Math.trunc(Number(req.routeParameter<string>('run')));
    const node = String(req.routeParameter<string>('node'));
    const token = String(req.routeParameter<string>('token'));
    const found = await WorkflowRun.query().find(run);
    const step = found?.steps?.[node] ?? null;
    if (found === null || step === null || typeof step !== 'object' || Array.isArray(step) || !hashEquals(N8nStep.callbackToken(found, node, Math.trunc(Number(step.startedAt ?? 0)) || 0), token)) {
        return json({ error: 'Unknown callback.' }, 404);
    }
    if (Buffer.byteLength(req.getContent()) > N8nStep.MAX_RESPONSE_BYTES * 4) {
        return json({ error: 'That’s more than ServerOS keeps. Send a smaller JSON object.' }, 413);
    }

    const body = req.isJson() ? req.json<unknown>() : req.getContent() === '' ? req.except([]) : req.getContent();
    if (!(await N8nStep.finishStep(found.id, node, 'callback', N8nStep.callbackResult(body)))) {
        return json({ error: 'This step isn’t waiting any more.' }, 409);
    }

    return json({ ok: true });
};
