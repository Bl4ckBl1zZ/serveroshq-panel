/**
 * App\Support\LastSignIn (app/Support/LastSignIn.php): the sign-in page marks the
 * method this browser used last (a plain cookie, kept 400 days).
 */
import { Cookie } from '@/server/http/cookies';
import type { Request } from '@/server/http/Request';
import { SocialAccount } from '@/server/models/SocialAccount';

const METHODS = ['password', 'passkey', 'google', 'github', 'sso'];

export const LastSignIn = {
    COOKIE: 'last_sign_in',
    DAYS: 400,

    remember(method: string): void {
        const m = method === 'recovery_code' ? 'password' : method;
        if (METHODS.includes(m)) Cookie.queue(LastSignIn.COOKIE, m, LastSignIn.DAYS * 24 * 60);
    },

    fromRequest(req: Request): string | null {
        const method = req.cookie(LastSignIn.COOKIE);
        if (typeof method !== 'string' || !METHODS.includes(method)) return null;
        if ((method === 'google' || method === 'github') && !SocialAccount.enabled().includes(method)) return null;
        return method;
    },
};
