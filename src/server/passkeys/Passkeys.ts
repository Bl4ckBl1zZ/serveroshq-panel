/**
 * Laravel\Passkeys\Passkeys (vendor/laravel/passkeys/src/Passkeys.php): the relying
 * party, allowed origins, timeout, and the optional login authorizer. The passkey
 * model is Laravel\Passkeys\Passkey and the user model App\Models\User (Fortify sets it).
 */
import { Auth } from '@/server/auth';
import type { Request } from '@/server/http/Request';
import { AuthenticationException } from '@/server/http/responses';
import { allowedPasskeyOrigins } from '@/server/http/middleware/app/simple';
import { config } from '@/server/laravel/config';
import type { Passkey } from '@/server/models/Passkey';
import type { User } from '@/server/models/User';

type LoginAuthorizer = (req: Request, user: User | null, passkey: Passkey) => unknown;

let authorizeLoginUsing: LoginAuthorizer | null = null;

export const Passkeys = {
    relyingPartyId(): string {
        return String(config('passkeys.relying_party_id') ?? '');
    },

    relyingPartyName(): string {
        return Passkeys.relyingPartyId();
    },

    /** config('passkeys.allowed_origins'), with AllowWorkspacePasskeys' additions for this request. */
    allowedOrigins(): string[] {
        const origins = allowedPasskeyOrigins().filter((o): o is string => typeof o === 'string' && o !== '');
        if (origins.length === 0) throw new Error('At least one passkey allowed origin must be configured.');
        return origins;
    },

    timeout(): number {
        const timeout = Number(config('passkeys.timeout', 60000));
        if (!Number.isInteger(timeout) || timeout < 1) throw new Error('Passkey timeout must be a positive integer.');
        return timeout;
    },

    authorizeLoginUsing(callback: LoginAuthorizer | null): void {
        authorizeLoginUsing = callback;
    },

    async allowsLogin(req: Request, passkey: Passkey): Promise<boolean> {
        if (authorizeLoginUsing === null) return true;
        return Boolean(await authorizeLoginUsing(req, await passkey.related<User>('user'), passkey));
    },
};

/** Auth::guard(config('passkeys.guard'))->user() ?? throw new AuthenticationException. */
export function passkeyUser(): User {
    const user = Auth.guard(String(config('passkeys.guard', 'web') ?? 'web')).user<User>();
    if (user === null) throw new AuthenticationException();
    return user;
}
