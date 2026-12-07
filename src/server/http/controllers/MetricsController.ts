/**
 * App\Http\Controllers\MetricsController (app/Http/Controllers/MetricsController.php):
 * GET api/metrics, a workspace's metrics in the Prometheus text format for a metrics token.
 */
import { app } from '@/server/laravel/container';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MetricsTokens } from '@/server/support/Metrics/MetricsTokens';
import { WorkspaceMetrics } from '@/server/support/Metrics/WorkspaceMetrics';
import { response, type HttpResponse } from '../responses';
import type { Handler } from '../types';

export const PER_MINUTE = 20;
export const CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';

function text(status: number, body: string, headers: Record<string, string> = {}): HttpResponse {
    return response(body, status, { 'Content-Type': CONTENT_TYPE, 'Cache-Control': 'no-store, private', ...headers });
}

export const __invoke: Handler = async (req) => {
    const token = await MetricsTokens.find(req.bearerToken());
    if (token === null) {
        return text(401, "# Send a metrics token as a bearer token. Make one on a Grafana account's page in ServerOS.\n", { 'WWW-Authenticate': 'Bearer' });
    }
    const workspace = (await token.related<Workspace>('workspace'))!;
    const user = (await token.related<User>('user'))!;
    if ((await workspace.roleOf(user)) === null || user.suspended_at != null) {
        return text(403, `# The token's owner is no longer a member of ${workspace.name}.\n`);
    }
    const why = await workspace.signInRefusal(user);
    if (why !== null) return text(403, `# ${why}\n`);
    if (!workspace.isActive()) return text(402, `# ${workspace.name} has no plan, so its metrics are off.\n`);

    const key = `metrics:${token.id}`;
    if (await RateLimiter.tooManyAttempts(key, PER_MINUTE)) {
        return text(429, `# Too many scrapes: a token may scrape ${PER_MINUTE} times a minute.\n`, { 'Retry-After': String(await RateLimiter.availableIn(key)) });
    }
    await RateLimiter.hit(key, 60);
    if (token.last_used_at == null || token.last_used_at.lt(now().subMinute())) {
        await token.forceFill({ last_used_at: now(), last_used_ip: req.ip() }).saveQuietly();
    }

    const metrics = app.make<WorkspaceMetrics>(WorkspaceMetrics.KEY, () => new WorkspaceMetrics());
    const body = await Cache.remember(`metrics:workspace:${workspace.id}`, 10, async () => WorkspaceMetrics.prometheus(await metrics.collect(workspace)));

    return text(200, String(body));
};
