/**
 * Laravel\Passkeys\Http\Controllers\PasskeyRegistrationController (routes from Fortify:
 * passkey.registration-options, passkey.store, passkey.destroy).
 *
 * index:   registration options as `{options}`, the serialised copy in the session
 *          under `passkey.registration_options`.
 * store:   PasskeyRegistrationRequest, then StorePasskey (PasskeyRegistered).
 * destroy: only your own passkey (403 otherwise), then DeletePasskey (PasskeyDeleted).
 */
import type { Request } from '@/server/http/Request';
import { abortUnless, JsonResponse } from '@/server/http/responses';
import type { Handler } from '@/server/http/types';
import type { Passkey } from '@/server/models/Passkey';
import { DeletePasskey } from '@/server/passkeys/Actions/DeletePasskey';
import { GenerateRegistrationOptions } from '@/server/passkeys/Actions/GenerateRegistrationOptions';
import { StorePasskey } from '@/server/passkeys/Actions/StorePasskey';
import { resolvePasskeyRegistrationRequest } from '@/server/passkeys/Http/Requests';
import { passkeyDeletedResponse, passkeyRegistrationResponse } from '@/server/passkeys/Http/Responses';
import { passkeyUser } from '@/server/passkeys/Passkeys';
import { WebAuthn } from '@/server/passkeys/WebAuthn';

export const index: Handler = async (req: Request) => {
    const user = passkeyUser();
    const options = await new GenerateRegistrationOptions().__invoke(user);
    req.session().put('passkey.registration_options', WebAuthn.toJson(options));
    return new JsonResponse({ options: WebAuthn.toBrowserArray(options) });
};

export const store: Handler = async (req: Request) => {
    const request = await resolvePasskeyRegistrationRequest(req);
    const user = passkeyUser();
    const passkey = await new StorePasskey().__invoke(user, req.string('name'), request.credential(), request.registrationOptions());
    return passkeyRegistrationResponse(req, passkey);
};

export const destroy: Handler = async (req: Request) => {
    const passkey = req.routeParameter<Passkey>('passkey');
    const user = passkeyUser();
    abortUnless(passkey.user_id === user.getKey(), 403);
    await new DeletePasskey().__invoke(user, passkey);
    return passkeyDeletedResponse(req);
};
