/**
 * Laravel\Passkeys\Http\Controllers\PasskeyLoginController (passkey.login-options,
 * passkey.login; guests only).
 *
 * index: sign-in options (discoverable, empty allow list) as `{options}`, the
 *        serialised copy in the session under `passkey.verification_options`.
 * store: PasskeyVerificationRequest, VerifyPasskey, then sign the passkey's owner in
 *        (remember me if asked), regenerate the session and answer with the vendor
 *        PasskeyLoginResponse (`{redirect}` to the intended URL or Fortify's home).
 *        A passkey is a full sign-in: there is no two-factor step (as in PHP).
 */
import { Auth } from '@/server/auth';
import type { Request } from '@/server/http/Request';
import { JsonResponse } from '@/server/http/responses';
import type { Handler } from '@/server/http/types';
import { config } from '@/server/laravel/config';
import type { User } from '@/server/models/User';
import { GenerateVerificationOptions } from '@/server/passkeys/Actions/GenerateVerificationOptions';
import { resolveVerifyPasskey } from '@/server/passkeys/Actions/VerifyPasskey';
import { resolvePasskeyVerificationRequest } from '@/server/passkeys/Http/Requests';
import { passkeyLoginResponse } from '@/server/passkeys/Http/Responses';
import { InvalidPasskeyException } from '@/server/passkeys/InvalidPasskeyException';
import { Passkeys } from '@/server/passkeys/Passkeys';
import { WebAuthn } from '@/server/passkeys/WebAuthn';

export const index: Handler = async (req: Request) => {
    const options = await new GenerateVerificationOptions().__invoke();
    req.session().put('passkey.verification_options', WebAuthn.toJson(options));
    return new JsonResponse({ options: WebAuthn.toBrowserArray(options) });
};

export const store: Handler = async (req: Request) => {
    const request = await resolvePasskeyVerificationRequest(req);
    const passkey = await resolveVerifyPasskey().__invoke(request.credential(), request.verificationOptions());
    const guard = Auth.guard(String(config('passkeys.guard', 'web') ?? 'web'));
    if (!(await Passkeys.allowsLogin(req, passkey))) throw InvalidPasskeyException.make('Unable to sign in with this account.');
    await guard.login(await passkey.related<User>('user'), request.remember());
    await req.session().regenerate();
    return passkeyLoginResponse(req);
};
