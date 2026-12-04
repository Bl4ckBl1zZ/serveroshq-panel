/**
 * Laravel\Sentinel\Http\Middleware\SentinelMiddleware (first in Pulse's `pulse` group): 401
 * unless the `laravel` driver allows the request. Outside the `local` environment it always
 * does; in `local` it refuses a public address that came through a trusted proxy, and fails
 * loudly for a private address reached through an Expose or ngrok tunnel.
 *
 * "From a trusted proxy" is read as: TrustProxies took the client address from the forwarded
 * header (the address differs from the peer's).
 */
import fs from 'node:fs';
import { config } from '@/server/laravel/config';
import { checkIp, PRIVATE_SUBNETS } from '@/server/laravel/ip';
import { basePath } from '@/server/laravel/paths';
import type { Request } from '../../Request';
import { HttpException } from '../../responses';
import type { Middleware } from '../../types';

function isPrivateIp(ip: string): boolean {
    return checkIp(ip, PRIVATE_SUBNETS);
}

function isFromTrustedProxy(req: Request): boolean {
    return req.remoteAddr() !== req.ip();
}

/** Drivers\Laravel::authorize. */
export function sentinelAuthorizes(req: Request): boolean {
    if (String(config('app.env', 'production')) !== 'local') return true;
    if (isPrivateIp(req.ip()) && !isFromTrustedProxy(req) && ['.sharedwithexpose.com', '.ngrok-free.app', '.ngrok.io'].some((suffix) => req.host().endsWith(suffix))) {
        throw new Error(
            `Unable to access "${req.method} /${req.path()}" using "local" environment, please change the environment or configure trusted proxies: https://laravel.com/docs/requests#configuring-trusted-proxies`,
        );
    }
    // Driver::isRunningOnDockerLocally.
    if (req.remoteAddr() === '127.0.0.1' && fs.existsSync(basePath('.dockerenv'))) return true;
    // Driver::authorizeAccessingViaReverseProxies.
    return !(!isPrivateIp(req.ip()) && isFromTrustedProxy(req));
}

/** `SentinelMiddleware:<driver>`: only the `laravel` driver exists, so every name falls back to it. */
export const sentinel: Middleware = async (req, next) => {
    if (!sentinelAuthorizes(req)) throw new HttpException(401);
    return next(req);
};
