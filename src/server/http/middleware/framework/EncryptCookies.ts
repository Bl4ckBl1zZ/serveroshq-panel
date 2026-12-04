/**
 * Illuminate\Cookie\Middleware\EncryptCookies (with bootstrap/app.php's except list).
 *
 * Incoming: every cookie not in the except list is decrypted and its
 * CookieValuePrefix checked; anything invalid becomes absent (PHP sets null).
 * Outgoing: response cookies are encrypted the same way unless `raw` or excepted.
 */
import { decryptCookieValue, encryptCookieValue, isUnencryptedCookie } from '../../cookies';
import type { Middleware } from '../../types';

export const encryptCookies: Middleware = async (req, next) => {
    const decrypted: Record<string, string> = {};
    for (const [name, value] of Object.entries(req.cookies)) {
        if (isUnencryptedCookie(name)) {
            decrypted[name] = value;
            continue;
        }
        const plain = typeof value === 'string' ? decryptCookieValue(name, value) : null;
        if (plain !== null) decrypted[name] = plain;
    }
    req.cookies = decrypted;
    const res = await next(req);
    res.cookies = res.cookies.map((c) => {
        if (c.raw || isUnencryptedCookie(c.name) || (c as { encrypted?: boolean }).encrypted) return c;
        // A forget cookie keeps its empty value (Laravel encrypts '' too, which is harmless; keep it plain).
        if (c.value === '' && (c.minutes ?? 0) < 0) return c;
        return { ...c, value: encryptCookieValue(c.name, c.value), encrypted: true } as typeof c;
    });
    return res;
};
