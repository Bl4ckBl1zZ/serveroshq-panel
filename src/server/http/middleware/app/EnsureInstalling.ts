/**
 * App\Http\Middleware\EnsureInstalling: the installer's routes exist only while a self-hosted
 * install isn't set up; `:code` routes also need the setup code entered in this session.
 */
import crypto from 'node:crypto';
import { Installer } from '@/server/support/Install/Installer';
import { SetupCode } from '@/server/support/Install/SetupCode';
import { redirect } from '../../redirect';
import type { Request } from '../../Request';
import { abortUnless, json } from '../../responses';
import type { Middleware } from '../../types';

export const SESSION_KEY = 'install.code';

/** EnsureInstalling::entered(): the session holds the current code's fingerprint. */
export function entered(request: Request, code: SetupCode = new SetupCode()): boolean {
    const fingerprint = code.fingerprint();
    const given = String(request.session().get(SESSION_KEY, '') ?? '');

    return fingerprint !== null && fingerprint.length === given.length && crypto.timingSafeEqual(Buffer.from(fingerprint), Buffer.from(given));
}

export const ensureInstalling: Middleware = async (req, next, needs?: string) => {
    abortUnless(await Installer.make().needed(), 404);

    if (needs === 'code' && !entered(req)) {
        return req.expectsJson() ? json({ message: 'Enter the setup code first.' }, 403) : redirect('/install').withErrors({ code: 'Enter the setup code first.' });
    }

    return next(req);
};
