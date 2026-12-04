/** tests/Feature/Auth/RememberMeTest.php. */
import { expect, test } from 'vitest';
import { Auth } from '@/server/auth';
import { Login } from '@/server/auth/events';
import { Event } from '@/server/events';
import { app } from '@/server/laravel/container';
import { Passkey } from '@/server/models/Passkey';
import type { User } from '@/server/models/User';
import { VerifyPasskey } from '@/server/passkeys/Actions/VerifyPasskey';
import { PasskeyVerificationRequest } from '@/server/passkeys/Http/Requests';
import type { PublicKeyCredential, PublicKeyCredentialRequestOptions } from '@/server/passkeys/WebAuthn';
import type { Request } from '@/server/http/Request';
import { UserFactory } from '@tests/factories';
import { assertAuthenticatedAs, assertGuest, authenticatedUser, flushSession, post, postJson, withUnencryptedCookie, type TestResponse } from '@tests/harness';

type ResponseCookie = TestResponse['baseResponse']['cookies'][number];

function rememberCookie(response: TestResponse): ResponseCookie | null {
    return response.baseResponse.cookies.find((cookie) => cookie.name.startsWith('remember_web_')) ?? null;
}

/** Auth::forgetGuards(), flushSession(), then come back with only the remember cookie. viaRemember is read inside that request. */
let viaRemember: boolean | null = null;
async function comeBackWith(cookie: ResponseCookie): Promise<TestResponse> {
    Auth.forgetTestUser();
    flushSession();
    viaRemember = null;
    Event.listen(Login, () => {
        viaRemember = Auth.viaRemember();
    });
    return withUnencryptedCookie(cookie.name, cookie.value).get('/settings/profile');
}

test('ticking Remember me keeps you signed in after the session ends', async () => {
    const user = await UserFactory.new().create();

    const response = await post('/login', { email: user.email, password: 'password', remember: 'on' });

    const cookie = rememberCookie(response);
    expect(cookie).not.toBeNull();

    (await comeBackWith(cookie!)).assertOk();
    expect((await authenticatedUser())?.getKey()).toBe(user.id);
    expect(viaRemember).toBe(true);
});

test('without Remember me there is no remember cookie', async () => {
    const user = await UserFactory.new().create();

    const response = await post('/login', { email: user.email, password: 'password' });

    await assertAuthenticatedAs(user);
    expect(rememberCookie(response)).toBeNull();
});

test('signing out on one device leaves your other remembered devices signed in', async () => {
    const user = await UserFactory.new().create();

    const phone = rememberCookie(await post('/login', { email: user.email, password: 'password', remember: 'on' }));

    Auth.forgetTestUser();
    flushSession();
    await post('/login', { email: user.email, password: 'password', remember: 'on' });
    await post('/logout');
    await assertGuest();

    (await comeBackWith(phone!)).assertOk();
    expect((await authenticatedUser())?.getKey()).toBe(user.id);
});

test('signing someone out everywhere still ends their remembered devices', async () => {
    const user = await UserFactory.new().create();
    const phone = rememberCookie(await post('/login', { email: user.email, password: 'password', remember: 'on' }));

    await ((await user.fresh()) as User).signOutEverywhere();

    (await comeBackWith(phone!)).assertRedirect();
    await assertGuest();
});

test('the sign-in page asks for passkey sign-ins to be remembered, and they are', async () => {
    const user = await UserFactory.new().create();
    const passkey = await Passkey.query().forceCreate({ user_id: user.id, name: 'Laptop', credential_id: 'abc', credential: [] });

    app.instance(
        VerifyPasskey.phpClass,
        new (class extends VerifyPasskey {
            override async __invoke(): Promise<Passkey> {
                return passkey;
            }
        })(),
    );
    app.instance(
        PasskeyVerificationRequest.phpClass,
        (req: Request) =>
            new (class extends PasskeyVerificationRequest {
                override rules() {
                    return { remember: ['boolean'] };
                }

                protected override passedValidation(): void {}

                override credential(): PublicKeyCredential {
                    return {} as PublicKeyCredential; // Mockery::mock(PublicKeyCredential::class)
                }

                override verificationOptions(): PublicKeyCredentialRequestOptions {
                    // PublicKeyCredentialRequestOptions::create('challenge')
                    return { kind: 'request', challenge: Buffer.from('challenge'), rpId: null, allowCredentials: [], userVerification: null, timeout: null, hints: [] };
                }
            })(req),
    );

    const response = await postJson('/passkeys/login?remember=1', []);

    response.assertOk();
    await assertAuthenticatedAs(user);
    expect(rememberCookie(response)).not.toBeNull();
});
