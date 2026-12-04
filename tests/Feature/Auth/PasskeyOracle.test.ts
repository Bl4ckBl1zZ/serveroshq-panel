/**
 * The passkey port against PHP (no Pest counterpart). tests/fixtures/passkeys/*.json come
 * from port/oracle/probes/PasskeysProbeTest.php: a software authenticator registered a
 * passkey and signed in through the real laravel/passkeys routes, and the probe kept the
 * options, the browser's credentials, the stored CredentialRecord JSON before and after
 * each use, and the responses.
 *
 * - PHP's own requests replayed here must leave byte-identical `passkeys.credential` JSON.
 * - A credential PHP stored verifies a fresh assertion signed here.
 * - Options JSON (browser and session copies) match PHP's keys and values.
 * - The failure cases answer as PHP did (422 messages; 500 for failed ceremony checks).
 */
import { describe, expect, test } from 'vitest';
import { Auth } from '@/server/auth';
import { db } from '@/server/db';
import { Passkey } from '@/server/models/Passkey';
import type { User } from '@/server/models/User';
import { passkeyAuthenticator } from '@/server/passkeys/authenticator';
import { credentialRecordFromArray, credentialRecordToArray } from '@/server/passkeys/WebAuthn';
import { UserFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, assertDatabaseHas, assertGuest, del, deleteJson, flushSession, getJson, post, postJson, testSession, withSession } from '@tests/harness';
import { SoftAuthenticator } from '@tests/Support/SoftAuthenticator';
import php from '../../fixtures/passkeys/passkeys.json';
import failures from '../../fixtures/passkeys/passkeys-failures.json';

type Json = Record<string, unknown>;

async function phpUser(): Promise<User> {
    const user = await UserFactory.new().create({ name: 'Sam Passkey', email: 'sam@example.com' });
    expect(user.id).toBe(php.user.id);
    expect(user.getPasskeyUserHandle().toString('base64url')).toBe(php.user.handle);
    return user;
}

async function rawCredential(passkey: Passkey): Promise<string> {
    const row = await db().selectFrom('passkeys').select('credential').where('id', '=', passkey.id).executeTakeFirstOrThrow();
    return String(row.credential);
}

async function storedPhpPasskey(user: User, credential: Json): Promise<Passkey> {
    return Passkey.query().forceCreate({ user_id: user.id, name: 'Laptop', credential_id: php.stored.credential_id, credential });
}

/** auth()->logout(), flushSession(), Auth::forgetGuards(): the stored session goes too, not just its data. */
async function guest(): Promise<void> {
    Auth.forgetTestUser();
    flushSession();
}

const withChallenge = (json: Json, challenge: string): Json => ({ ...json, challenge });

describe('PHP-made data', () => {
    test('a registration PHP checked stores the same CredentialRecord JSON', async () => {
        const user = await phpUser();
        await Passkey.query().forceCreate({ user_id: user.id, name: 'Old key', credential_id: 'b2xkLWtleQ', credential: [] });
        actingAs(user);
        withSession({ 'auth.password_confirmed_at': Math.floor(Date.now() / 1000), 'passkey.registration_options': php.registration_options_session });

        const response = await postJson('/user/passkeys', { name: 'Laptop', credential: php.registration_credential });

        response.assertOk();
        const passkey = await Passkey.query().where('name', 'Laptop').firstOrFail();
        response.assertExactJson({ status: 'passkey-registered', id: String(passkey.id), name: 'Laptop' });
        expect(passkey.credential_id).toBe(php.stored.credential_id);
        expect(await rawCredential(passkey)).toBe(php.stored.raw_credential_column);
        expect(passkey.credential).toEqual(php.stored.credential);
        expect(passkey.authenticator).toBe('1Password');
        expect(passkeyAuthenticator(passkey)).toBe(php.stored.authenticator);
        expect(Object.keys(passkey.toArray()).sort()).toEqual(Object.keys(php.stored.to_array).sort());
        expect(testSession().has('passkey.registration_options')).toBe(false);
        await assertDatabaseHas('account_events', { user_id: user.id, event: 'passkey.added' });
    });

    test('confirming with PHP’s assertion writes back what PHP wrote', async () => {
        const user = await phpUser();
        const passkey = await storedPhpPasskey(user, php.stored.credential);
        actingAs(user);
        withSession({ 'passkey.verification_options': php.confirm_options_session });

        (await postJson('/passkeys/confirm', { credential: php.confirm_assertion })).assertOk().assertExactJson(php.confirm_store.json);

        expect((await passkey.fresh())!.credential).toEqual(php.after_confirm);
        expect(testSession().get('auth.password_confirmed_at')).toBeTypeOf('number');
        // PasskeyVerified reached RecordAccountEvents: the session has shown a passkey.
        expect(testSession().get('auth.passkey_verified')).toBe(user.id);
    });

    test('signing in with PHP’s assertion writes back the same raw JSON and signs in', async () => {
        const user = await phpUser();
        const passkey = await storedPhpPasskey(user, php.before_login);
        withSession({ 'passkey.verification_options': php.login_options_session });

        const response = await postJson('/passkeys/login', { credential: php.login_assertion, remember: true });

        response.assertOk().assertExactJson(php.login_store.json);
        expect(await rawCredential(passkey)).toBe(php.after_login_raw);
        expect((await passkey.fresh())!.last_used_at).not.toBeNull();
        await assertAuthenticatedAs(user);
    });

    test('a passkey PHP stored verifies an assertion signed here', async () => {
        const user = await phpUser();
        const passkey = await storedPhpPasskey(user, php.after_login);
        const authenticator = new SoftAuthenticator('serveros.test', 'https://serveros.test', php.private_key_pem, Buffer.from(php.stored.credential_id, 'base64url'));
        authenticator.counter = php.after_login.counter;

        const options = (await getJson('/passkeys/login/options')).assertOk().json('options') as Json;
        const response = await postJson('/passkeys/login', { credential: authenticator.assert(options as { challenge: string }, user.getPasskeyUserHandle()) });

        response.assertOk();
        await assertAuthenticatedAs(user);
        expect((await passkey.fresh())!.credential).toEqual({ ...php.after_login, counter: php.after_login.counter + 1 });
    });

    test('an older record without uvInitialized gets the backup flags and keeps no uvInitialized', async () => {
        const record = credentialRecordFromArray({ ...php.stored.credential, trustPath: { type: 'Webauthn\\TrustPath\\EmptyTrustPath' }, uvInitialized: undefined, backupEligible: undefined, backupStatus: undefined });
        expect(credentialRecordToArray(record)).toEqual(Object.fromEntries(Object.entries(php.stored.credential).filter(([k]) => !['uvInitialized', 'backupEligible', 'backupStatus'].includes(k))));

        const user = await phpUser();
        const authenticator = new SoftAuthenticator('serveros.test', 'https://serveros.test', php.private_key_pem, Buffer.from(php.stored.credential_id, 'base64url'));
        const { uvInitialized: _uv, backupEligible: _be, backupStatus: _bs, ...older } = php.stored.credential;
        const passkey = await storedPhpPasskey(user, older);
        const options = (await getJson('/passkeys/login/options')).json('options') as { challenge: string };
        (await postJson('/passkeys/login', { credential: authenticator.assert(options, null) })).assertOk();

        // As failures.after_missing_user_handle shows PHP doing: flags added, uvInitialized left out.
        expect(Object.keys(failures.after_missing_user_handle)).toEqual(Object.keys((await passkey.fresh())!.credential));
        expect((await passkey.fresh())!.credential).toEqual({ ...older, counter: 1, backupEligible: true, backupStatus: true });
    });
});

describe('options', () => {
    test('registration options match PHP’s, in the browser and in the session', async () => {
        const user = await phpUser();
        await Passkey.query().forceCreate({ user_id: user.id, name: 'Old key', credential_id: 'b2xkLWtleQ', credential: [] });
        actingAs(user);
        withSession({ 'auth.password_confirmed_at': Math.floor(Date.now() / 1000) });

        const response = (await getJson('/user/passkeys/options')).assertOk();
        const options = response.json('options') as Json;
        const challenge = String(options.challenge);

        expect(Buffer.from(challenge, 'base64url')).toHaveLength(32);
        expect(JSON.stringify(response.json())).toBe(JSON.stringify({ options: withChallenge(php.registration_options_response.options, challenge) }));
        expect(testSession().get('passkey.registration_options')).toBe(php.registration_options_session.replace(php.registration_options_response.options.challenge, challenge));
    });

    test('confirmation options allow the user’s passkeys, like PHP’s', async () => {
        const user = await phpUser();
        await Passkey.query().forceCreate({ user_id: user.id, name: 'Old key', credential_id: 'b2xkLWtleQ', credential: [] });
        await storedPhpPasskey(user, php.stored.credential);
        actingAs(user);

        const response = (await getJson('/passkeys/confirm/options')).assertOk();
        const challenge = String(response.json('options.challenge'));

        expect(JSON.stringify(response.json())).toBe(JSON.stringify({ options: withChallenge(php.confirm_options_response.options, challenge) }));
        expect(testSession().get('passkey.verification_options')).toBe(php.confirm_options_session.replace(php.confirm_options_response.options.challenge, challenge));
    });

    test('sign-in options match PHP’s', async () => {
        const response = (await getJson('/passkeys/login/options')).assertOk();
        const challenge = String(response.json('options.challenge'));

        expect(JSON.stringify(response.json())).toBe(JSON.stringify({ options: withChallenge(php.login_options_response.options, challenge) }));
        expect(testSession().get('passkey.verification_options')).toBe(php.login_options_session.replace(php.login_options_response.options.challenge, challenge));
    });
});

describe('answers like PHP', () => {
    async function signedInWithKey() {
        const user = await phpUser();
        const authenticator = new SoftAuthenticator();
        const passkey = await Passkey.query().forceCreate({
            user_id: user.id,
            name: 'Laptop',
            credential_id: authenticator.credentialId.toString('base64url'),
            credential: {
                publicKeyCredentialId: authenticator.credentialId.toString('base64url'),
                type: 'public-key',
                transports: [],
                attestationType: 'none',
                trustPath: [],
                aaguid: '00000000-0000-0000-0000-000000000000',
                credentialPublicKey: Buffer.from(authenticator.cose()).toString('base64url'),
                userHandle: user.getPasskeyUserHandle().toString('base64url'),
                counter: 0,
            },
        });
        return { user, authenticator, passkey };
    }

    async function attempt(authenticator: SoftAuthenticator, user: User, mutate: (credential: Json) => Json = (c) => c) {
        await guest();
        const options = (await getJson('/passkeys/login/options')).json('options') as { challenge: string };
        const response = await postJson('/passkeys/login', { credential: mutate(authenticator.assert(options, user.getPasskeyUserHandle()) as unknown as Json) });
        expect(testSession().has('passkey.verification_options')).toBe(false);
        return response;
    }

    test('failed checks are server errors and sign nobody in', async () => {
        const { user, authenticator } = await signedInWithKey();

        const tampered = await attempt(authenticator, user, (c) => {
            const response = c.response as Json;
            const sig = Buffer.from(String(response.signature), 'base64url');
            sig[10] ^= 1;
            return { ...c, response: { ...response, signature: sig.toString('base64url') } };
        });
        tampered.assertStatus(failures.tampered_signature.status);
        await assertGuest();

        authenticator.origin = 'https://evil.test';
        (await attempt(authenticator, user)).assertStatus(failures.wrong_origin.status);
        authenticator.origin = 'https://serveros.test';

        (await attempt(authenticator, user, (c) => ({ ...c, response: { ...(c.response as Json), userHandle: Buffer.alloc(32, 'z').toString('base64url') } }))).assertStatus(
            failures.other_user_handle.status,
        );
        await assertGuest();

        (await attempt(authenticator, user, (c) => ({ ...c, response: { ...(c.response as Json), userHandle: undefined } }))).assertStatus(failures.missing_user_handle.status);
        authenticator.counter -= 1;
        (await attempt(authenticator, user)).assertStatus(failures.counter_not_advanced.status);
    });

    test('validation and lookup failures are 422s with PHP’s messages', async () => {
        const { user, authenticator } = await signedInWithKey();

        await guest();
        (await postJson('/passkeys/login', { credential: php.login_assertion })).assertStatus(422).assertExactJson(php.login_no_session.json);

        await getJson('/passkeys/login/options');
        (await postJson('/passkeys/login', { credential: { ...php.login_assertion, id: 'dW5rbm93bg', rawId: 'dW5rbm93bg' } })).assertStatus(422).assertExactJson(php.login_unknown.json);

        await getJson('/passkeys/login/options');
        (await postJson('/passkeys/login', { credential: { id: 'x', rawId: 'x', type: 'public-key', response: { a: 'b' } } })).assertStatus(422).assertExactJson(php.login_bad_format.json);

        await getJson('/passkeys/login/options');
        (await postJson('/passkeys/login', { credential: authenticator.register({ challenge: 'abc' }) })).assertStatus(422).assertExactJson(failures.attestation_to_login.json);

        // Someone else's passkey can't confirm for you.
        const other = await UserFactory.new().create();
        const theirs = new SoftAuthenticator();
        await Passkey.query().forceCreate({
            user_id: other.id,
            name: 'Phone',
            credential_id: theirs.credentialId.toString('base64url'),
            credential: {},
        });
        actingAs(user);
        const options = (await getJson('/passkeys/confirm/options')).json('options') as { challenge: string };
        (await postJson('/passkeys/confirm', { credential: theirs.assert(options, other.getPasskeyUserHandle()) })).assertStatus(422).assertExactJson(failures.confirm_other_users_passkey.json);
    });

    test('registration failures', async () => {
        const { user, authenticator } = await signedInWithKey();
        actingAs(user);
        withSession({ 'auth.password_confirmed_at': Math.floor(Date.now() / 1000) });

        (await postJson('/user/passkeys', { name: 'Laptop', credential: php.registration_credential })).assertStatus(422).assertExactJson(php.registration_no_session.json);
        (await postJson('/user/passkeys', { name: '', credential: { type: 'nope' } })).assertStatus(422).assertExactJson(php.registration_invalid.json);

        let options = (await getJson('/user/passkeys/options')).json('options') as { challenge: string };
        const dupe = new SoftAuthenticator('serveros.test', 'https://serveros.test', undefined, authenticator.credentialId);
        (await postJson('/user/passkeys', { name: 'Again', credential: dupe.register(options) })).assertStatus(422).assertExactJson(failures.register_duplicate.json);

        options = (await getJson('/user/passkeys/options')).json('options') as { challenge: string };
        (await postJson('/user/passkeys', { name: 'Wrong', credential: authenticator.assert(options, user.getPasskeyUserHandle()) })).assertStatus(422).assertExactJson(failures.register_with_assertion.json);

        await getJson('/user/passkeys/options');
        (await postJson('/user/passkeys', { name: 'Wrong', credential: new SoftAuthenticator().register({ challenge: 'AAAA' }) })).assertStatus(failures.register_wrong_challenge.status);

        options = (await getJson('/user/passkeys/options')).json('options') as { challenge: string };
        (await postJson('/user/passkeys', { name: 'Packed', credential: new SoftAuthenticator().register(options, 'packed') })).assertStatus(422).assertExactJson(failures.register_packed.json);
        expect(testSession().has('passkey.registration_options')).toBe(failures.register_packed.session_options_left);
    });

    test('the page (non-JSON) answers redirect like PHP’s', async () => {
        const { user, authenticator, passkey } = await signedInWithKey();
        await user.forceFill({ two_factor_secret: 'x', two_factor_confirmed_at: new Date() }).save();

        await guest();
        let options = (await getJson('/passkeys/login/options')).json('options') as { challenge: string };
        const signIn = await post('/passkeys/login', { credential: authenticator.assert(options, user.getPasskeyUserHandle()) as unknown as Json });
        signIn.assertStatus(302).assertRedirect(failures.login_html_two_factor_user.location);
        await assertAuthenticatedAs(user);
        expect(testSession().get('login.id', null)).toBe(failures.login_html_two_factor_user.session_login_id);

        (await getJson('/passkeys/login/options')).assertStatus(302).assertRedirect(failures.login_options_when_signed_in.location);

        actingAs(user);
        options = (await getJson('/passkeys/confirm/options')).json('options') as { challenge: string };
        (await post('/passkeys/confirm', { credential: authenticator.assert(options, user.getPasskeyUserHandle()) as unknown as Json })).assertRedirect(failures.confirm_html.location);

        withSession({ 'auth.password_confirmed_at': Math.floor(Date.now() / 1000) });
        const other = await UserFactory.new().create();
        const theirs = await Passkey.query().forceCreate({ user_id: other.id, name: 'Phone', credential_id: 'eQ', credential: {} });
        (await deleteJson(`/user/passkeys/${theirs.id}`)).assertStatus(failures.destroy_other.status);
        const deleted = await del(`/user/passkeys/${passkey.id}`);
        deleted.assertStatus(302);
        expect(testSession().get('status')).toBe(failures.destroy_html.status_flash);
        expect(await Passkey.query().where('id', passkey.id).exists()).toBe(false);
        (await deleteJson(`/user/passkeys/${theirs.id}`)).assertStatus(403);
    });

    test('deleting answers like PHP', async () => {
        const user = await phpUser();
        const passkey = await Passkey.query().forceCreate({ user_id: user.id, name: 'Old key', credential_id: 'b2xkLWtleQ', credential: [] });
        actingAs(user);
        withSession({ 'auth.password_confirmed_at': Math.floor(Date.now() / 1000) });

        (await deleteJson(`/user/passkeys/${passkey.id}`)).assertOk().assertExactJson(php.destroy.json);
        await assertDatabaseHas('account_events', { user_id: user.id, event: 'passkey.removed' });
    });

    test('a workspace address is an allowed origin there, and only there', async () => {
        const user = await phpUser();
        const authenticator = new SoftAuthenticator('serveros.test', 'https://cloud.serveros.test', php.private_key_pem, Buffer.from(php.stored.credential_id, 'base64url'));
        authenticator.counter = php.after_login.counter;
        await storedPhpPasskey(user, php.after_login);

        let options = (await getJson('https://serveros.test/passkeys/login/options')).json('options') as { challenge: string };
        (await postJson('https://serveros.test/passkeys/login', { credential: authenticator.assert(options, user.getPasskeyUserHandle()) })).assertStatus(500);
        await assertGuest();

        options = (await getJson('https://cloud.serveros.test/passkeys/login/options')).json('options') as { challenge: string };
        (await postJson('https://cloud.serveros.test/passkeys/login', { credential: authenticator.assert(options, user.getPasskeyUserHandle()) })).assertOk();
        await assertAuthenticatedAs(user);
    });

    test('the passkey endpoints document', async () => {
        (await getJson('/.well-known/passkey-endpoints')).assertOk().assertExactJson(php.well_known);
    });
});
