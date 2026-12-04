/**
 * Laravel\Fortify\Http\Requests\TwoFactorLoginRequest: the user who passed the
 * password step (session `login.id`), and the code or recovery code they typed.
 *
 *   const request = await TwoFactorLoginRequest.resolve(req);  // validates code/recovery_code
 *   const user = await request.challengedUser();
 */
import type { Request } from '@/server/http/Request';
import { HttpResponseException } from '@/server/http/responses';
import { decrypt } from '@/server/laravel/encrypter';
import { hashEquals } from '@/server/laravel/hmac';
import { Validator } from '@/server/laravel/validation';
import { User } from '@/server/models/User';
import { phpEmpty } from './TwoFactorAuthenticatable';
import { twoFactorProvider } from './TwoFactorAuthenticationProvider';
import { failedTwoFactorLoginResponse } from './twoFactorResponses';

export class TwoFactorLoginRequest {
    protected challenged: User | null = null;
    protected rememberValue: boolean | null = null;

    constructor(readonly req: Request) {}

    /** Resolving the form request: authorize() is true, then the rules. */
    static async resolve(req: Request): Promise<TwoFactorLoginRequest> {
        await Validator.make(req.all(), { code: 'nullable|string', recovery_code: 'nullable|string' }).validate();
        return new TwoFactorLoginRequest(req);
    }

    async hasValidCode(): Promise<boolean> {
        const code = this.req.input('code');
        if (phpEmpty(code)) return false;
        const user = await this.challengedUser();
        const result = await twoFactorProvider().verify(String(decrypt(user.two_factor_secret)), String(code));
        if (result) this.req.session().forget('login.id');
        return result;
    }

    async validRecoveryCode(): Promise<string | null> {
        const recovery = this.req.input('recovery_code');
        if (phpEmpty(recovery)) return null;
        const user = await this.challengedUser();
        const code = user.recoveryCodes().find((known) => hashEquals(known, String(recovery))) ?? null;
        if (code) this.req.session().forget('login.id');
        return code;
    }

    async hasChallengedUser(): Promise<boolean> {
        if (this.challenged) return true;
        const session = this.req.session();
        return session.has('login.id') && (await User.find(session.get('login.id'))) !== null;
    }

    async challengedUser(): Promise<User> {
        if (this.challenged) return this.challenged;
        const session = this.req.session();
        const user = session.has('login.id') ? await User.find(session.get('login.id')) : null;
        if (!user) throw new HttpResponseException(failedTwoFactorLoginResponse(this.req));
        return (this.challenged = user);
    }

    remember(): boolean {
        if (!this.rememberValue) this.rememberValue = Boolean(this.req.session().pull('login.remember', false));
        return this.rememberValue;
    }
}
