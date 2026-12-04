/**
 * Model hook bodies that call into domains not ported yet.
 *
 * Each `hooks/<Model>.ts` exports named functions made with `notPortedHook(...)`; the
 * model registers them in booted() exactly where PHP runs them, so the event order
 * is right and the gap is loud: the hook throws NotPortedError when it runs. The
 * domain port replaces the function body with the real call. Parity tooling finds
 * them through `isNotPorted()` (server/http/types.ts).
 */
import { notPorted } from '@/server/http/types';

export class NotPortedError extends Error {
    constructor(readonly what: string) {
        super(`Not ported yet: ${what}`);
        this.name = 'NotPortedError';
    }
}

/** A hook body that throws NotPortedError naming the PHP code it stands for. */
export function notPortedHook<A extends unknown[]>(what: string) {
    return notPorted(what, (..._args: A): never => {
        throw new NotPortedError(what);
    });
}
