/**
 * Laravel\Passkeys\Http\Controllers\PasskeyConfirmationController (passkey.confirm-options,
 * passkey.confirm; signed in).
 *
 * index: options allowing the user's own passkeys, the serialised copy in the session
 *        under `passkey.verification_options`.
 * store: PasskeyVerificationRequest, VerifyPasskey for this user, then the password
 *        counts as confirmed (`auth.password_confirmed_at`) and PasskeyConfirmationResponse.
 */
import type { Request } from '@/server/http/Request';
import { JsonResponse } from '@/server/http/responses';
import type { Handler } from '@/server/http/types';
import { GenerateVerificationOptions } from '@/server/passkeys/Actions/GenerateVerificationOptions';
import { resolveVerifyPasskey } from '@/server/passkeys/Actions/VerifyPasskey';
import { resolvePasskeyVerificationRequest } from '@/server/passkeys/Http/Requests';
import { passkeyConfirmationResponse } from '@/server/passkeys/Http/Responses';
import { passkeyUser } from '@/server/passkeys/Passkeys';
import { WebAuthn } from '@/server/passkeys/WebAuthn';

export const index: Handler = async (req: Request) => {
    const user = passkeyUser();
    const options = await new GenerateVerificationOptions().__invoke(user);
    req.session().put('passkey.verification_options', WebAuthn.toJson(options));
    return new JsonResponse({ options: WebAuthn.toBrowserArray(options) });
};

export const store: Handler = async (req: Request) => {
    const request = await resolvePasskeyVerificationRequest(req);
    const user = passkeyUser();
    await resolveVerifyPasskey().__invoke(request.credential(), request.verificationOptions(), user);
    req.session().passwordConfirmed();
    return passkeyConfirmationResponse(req);
};
