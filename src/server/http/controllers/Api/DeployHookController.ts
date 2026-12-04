/**
 * App\Http\Controllers\Api\DeployHookController (app/Http/Controllers/Api/DeployHookController.php):
 * an app's deploy hook. Anyone with its secret address can deploy the app, so a CI job or a git
 * host's webhook can.
 *
 *   __invoke  POST api/hooks/deploy/{token}  deploy-hooks.receive
 */
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { DeployHooks } from '@/server/support/Deploys/DeployHooks';
import { json } from '../../responses';
import type { Handler } from '../../types';

export const __invoke: Handler = async (req) => {
    const hook = await DeployHooks.find(req.routeParameter<string>('token'));
    if (hook === null) return json({ error: 'Unknown deploy hook.' }, 404);

    const key = 'deploy-hook:' + hook.id;
    if (await RateLimiter.tooManyAttempts(key, DeployHooks.PER_MINUTE)) {
        return json({ error: 'Too many deploys from this hook. Try again in a minute.' }, 429, { 'Retry-After': String(await RateLimiter.availableIn(key)) });
    }
    await RateLimiter.hit(key, 60);

    const answer = await DeployHooks.make().handle(hook, req);

    return json(answer.body, answer.status);
};
