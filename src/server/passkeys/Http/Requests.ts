/**
 * Laravel\Passkeys\Http\Requests\PasskeyRegistrationRequest and PasskeyVerificationRequest:
 * validate the browser's credential JSON, deserialise it (any failure is "Invalid
 * credential format."), and pull the ceremony options from the session (missing:
 * "... session expired. Please try again.").
 *
 * Both resolve through the container under their PHP class names, so a test can bind
 * a subclass the way RememberMeTest does: `app.instance(PasskeyVerificationRequest.phpClass,
 * (req) => new MyRequest(req))`.
 */
import type { Request } from '@/server/http/Request';
import { app } from '@/server/laravel/container';
import { __ } from '@/server/laravel/translator';
import type { Rules } from '@/server/laravel/validation/Validator';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { publicKeyCredentialFromJson, WebAuthn, type PublicKeyCredential, type PublicKeyCredentialCreationOptions, type PublicKeyCredentialRequestOptions } from '../WebAuthn';

abstract class PasskeyRequest {
    protected publicKeyCredential!: PublicKeyCredential;

    constructor(readonly request: Request) {}

    abstract rules(): Rules;

    /** FormRequest::validateResolved: authorize (always true), rules, passedValidation. */
    async validateResolved(): Promise<this> {
        await this.request.validate(this.rules());
        this.passedValidation();
        return this;
    }

    protected passedValidation(): void {
        try {
            this.publicKeyCredential = publicKeyCredentialFromJson(this.request.input('credential'));
        } catch {
            throw ValidationException.withMessages({ credential: __('Invalid credential format.') });
        }
    }

    credential(): PublicKeyCredential {
        return this.publicKeyCredential;
    }

    protected pullOptions(key: string, expired: string): string {
        const serialized = this.request.session().pull<string | null>(key, null);
        if (!serialized) throw ValidationException.withMessages({ credential: __(expired) });
        return serialized;
    }
}

const credentialRules = (): Rules => ({
    credential: ['required', 'array'],
    'credential.id': ['required', 'string'],
    'credential.rawId': ['required', 'string'],
    'credential.type': ['required', 'string', 'in:public-key'],
    'credential.response': ['required', 'array'],
});

export class PasskeyRegistrationRequest extends PasskeyRequest {
    static phpClass = 'Laravel\\Passkeys\\Http\\Requests\\PasskeyRegistrationRequest';

    rules(): Rules {
        return { name: ['required', 'string', 'max:255'], ...credentialRules() };
    }

    registrationOptions(): PublicKeyCredentialCreationOptions {
        return WebAuthn.creationOptionsFromJson(this.pullOptions('passkey.registration_options', 'Passkey registration session expired. Please try again.'));
    }
}

export class PasskeyVerificationRequest extends PasskeyRequest {
    static phpClass = 'Laravel\\Passkeys\\Http\\Requests\\PasskeyVerificationRequest';

    rules(): Rules {
        return { ...credentialRules(), remember: ['boolean'] };
    }

    remember(): boolean {
        return this.request.boolean('remember', false);
    }

    verificationOptions(): PublicKeyCredentialRequestOptions {
        return WebAuthn.requestOptionsFromJson(this.pullOptions('passkey.verification_options', 'Passkey verification session expired. Please try again.'));
    }
}

type RequestFactory<T> = (req: Request) => T;

/** Resolve (container seam) and validate a passkey form request, like a type-hinted FormRequest. */
async function resolveRequest<T extends PasskeyRequest>(key: string, req: Request, make: RequestFactory<T>): Promise<T> {
    const factory = app.make<RequestFactory<T>>(key, () => make);
    return factory(req).validateResolved();
}

export function resolvePasskeyRegistrationRequest(req: Request): Promise<PasskeyRegistrationRequest> {
    return resolveRequest(PasskeyRegistrationRequest.phpClass, req, (r) => new PasskeyRegistrationRequest(r));
}

export function resolvePasskeyVerificationRequest(req: Request): Promise<PasskeyVerificationRequest> {
    return resolveRequest(PasskeyVerificationRequest.phpClass, req, (r) => new PasskeyVerificationRequest(r));
}
