<?php
/*
 * Oracle probe for the passkeys port: a software authenticator (P-256, "none"
 * attestation) registers a passkey and signs in through the real Fortify/laravel
 * passkeys routes, and everything PHP produced is written to
 * port/oracle/probes/out/passkeys.json and passkeys-failures.json, copied to
 * next/tests/fixtures/passkeys/ with the debug `trace` of 500 answers cut down to
 * {message, exception}. Each run makes a new key pair and challenges, so re-copy both.
 *   port/oracle/run.sh vendor/bin/pest port/oracle/probes/PasskeysProbeTest.php
 */

use App\Models\User;
use CBOR\ByteStringObject;
use CBOR\MapObject;
use CBOR\NegativeIntegerObject;
use CBOR\TextStringObject;
use CBOR\UnsignedIntegerObject;
use Laravel\Passkeys\Passkey;
use ParagonIE\ConstantTime\Base64UrlSafe;

uses(Tests\TestCase::class, Illuminate\Foundation\Testing\RefreshDatabase::class);

function passkeys_probe_dump(string $name, mixed $data): void
{
    @mkdir(__DIR__.'/out', 0777, true);
    file_put_contents(__DIR__."/out/{$name}.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
}

final class SoftAuthenticator
{
    public \OpenSSLAsymmetricKey $key;

    public string $credentialId;

    public string $aaguid;

    public int $counter = 0;

    public function __construct(public string $rpId, public string $origin)
    {
        $this->key = openssl_pkey_new(['private_key_type' => OPENSSL_KEYTYPE_EC, 'curve_name' => 'prime256v1']);
        $this->credentialId = random_bytes(20);
        $this->aaguid = hex2bin('bada5566a7aa401fbd9645619a55120d'); // 1Password
    }

    public function cose(): string
    {
        $d = openssl_pkey_get_details($this->key)['ec'];
        $map = MapObject::create()
            ->add(UnsignedIntegerObject::create(1), UnsignedIntegerObject::create(2))
            ->add(UnsignedIntegerObject::create(3), NegativeIntegerObject::create(-7))
            ->add(NegativeIntegerObject::create(-1), UnsignedIntegerObject::create(1))
            ->add(NegativeIntegerObject::create(-2), ByteStringObject::create(str_pad($d['x'], 32, "\0", STR_PAD_LEFT)))
            ->add(NegativeIntegerObject::create(-3), ByteStringObject::create(str_pad($d['y'], 32, "\0", STR_PAD_LEFT)));

        return (string) $map;
    }

    private function authData(int $flags, bool $attested): string
    {
        $data = hash('sha256', $this->rpId, true).chr($flags).pack('N', $this->counter);
        if ($attested) {
            $data .= $this->aaguid.pack('n', strlen($this->credentialId)).$this->credentialId.$this->cose();
        }

        return $data;
    }

    private function clientData(string $type, string $challenge): string
    {
        return json_encode(['type' => $type, 'challenge' => $challenge, 'origin' => $this->origin, 'crossOrigin' => false], JSON_UNESCAPED_SLASHES);
    }

    /** navigator.credentials.create() as @simplewebauthn/browser's startRegistration() returns it. */
    public function register(array $options): array
    {
        $clientData = $this->clientData('webauthn.create', $options['challenge']);
        $authData = $this->authData(0x01 | 0x04 | 0x08 | 0x10 | 0x40, true);
        $attestation = (string) MapObject::create()
            ->add(TextStringObject::create('fmt'), TextStringObject::create('none'))
            ->add(TextStringObject::create('attStmt'), MapObject::create())
            ->add(TextStringObject::create('authData'), ByteStringObject::create($authData));
        $id = Base64UrlSafe::encodeUnpadded($this->credentialId);

        return [
            'id' => $id,
            'rawId' => $id,
            'type' => 'public-key',
            'response' => [
                'clientDataJSON' => Base64UrlSafe::encodeUnpadded($clientData),
                'attestationObject' => Base64UrlSafe::encodeUnpadded($attestation),
                'transports' => ['hybrid', 'internal'],
                'publicKeyAlgorithm' => -7,
                'authenticatorData' => Base64UrlSafe::encodeUnpadded($authData),
            ],
            'clientExtensionResults' => new stdClass,
            'authenticatorAttachment' => 'platform',
        ];
    }

    /** navigator.credentials.get() as startAuthentication() returns it. */
    public function assert(array $options, string $userHandle): array
    {
        $this->counter++;
        $clientData = $this->clientData('webauthn.get', $options['challenge']);
        $authData = $this->authData(0x01 | 0x04 | 0x08 | 0x10, false);
        openssl_sign($authData.hash('sha256', $clientData, true), $signature, $this->key, OPENSSL_ALGO_SHA256);
        $id = Base64UrlSafe::encodeUnpadded($this->credentialId);

        return [
            'id' => $id,
            'rawId' => $id,
            'type' => 'public-key',
            'response' => [
                'clientDataJSON' => Base64UrlSafe::encodeUnpadded($clientData),
                'authenticatorData' => Base64UrlSafe::encodeUnpadded($authData),
                'signature' => Base64UrlSafe::encodeUnpadded($signature),
                'userHandle' => Base64UrlSafe::encodeUnpadded($userHandle),
            ],
            'clientExtensionResults' => new stdClass,
            'authenticatorAttachment' => 'platform',
        ];
    }
}

test('passkeys end to end', function () {
    $out = ['app_key' => config('app.key'), 'rp_id' => config('passkeys.relying_party_id'), 'origins' => config('passkeys.allowed_origins')];
    $auth = new SoftAuthenticator(config('passkeys.relying_party_id'), config('app.url'));
    openssl_pkey_export($auth->key, $pem);
    $out['private_key_pem'] = $pem;

    $user = User::factory()->create(['name' => 'Sam Passkey', 'email' => 'sam@example.com']);
    $out['user'] = ['id' => $user->id, 'name' => $user->name, 'email' => $user->email, 'handle' => Base64UrlSafe::encodeUnpadded($user->getPasskeyUserHandle())];
    $other = Passkey::query()->forceCreate(['user_id' => $user->id, 'name' => 'Old key', 'credential_id' => 'b2xkLWtleQ', 'credential' => []]);

    // Registration options (the JSON the browser gets) and what goes in the session.
    $this->actingAs($user)->withSession(['auth.password_confirmed_at' => time()]);
    $res = $this->getJson('/user/passkeys/options')->assertOk();
    $out['registration_options_response'] = $res->json();
    $out['registration_options_session'] = session('passkey.registration_options');

    $credential = $auth->register($res->json('options'));
    $out['registration_credential'] = json_decode(json_encode($credential), true);
    $store = $this->postJson('/user/passkeys', ['name' => 'Laptop', 'credential' => $credential]);
    $out['registration_store_status'] = $store->status();
    $out['registration_store_response'] = $store->json();
    $passkey = Passkey::query()->where('name', 'Laptop')->firstOrFail();
    $out['stored'] = ['credential_id' => $passkey->credential_id, 'credential' => $passkey->credential, 'raw_credential_column' => $passkey->getRawOriginal('credential'), 'authenticator' => $passkey->authenticator, 'to_array' => $passkey->toArray()];

    // Registering again without options in the session.
    $again = $this->postJson('/user/passkeys', ['name' => 'Laptop', 'credential' => $credential]);
    $out['registration_no_session'] = ['status' => $again->status(), 'json' => $again->json()];
    $invalid = $this->postJson('/user/passkeys', ['name' => '', 'credential' => ['type' => 'nope']]);
    $out['registration_invalid'] = ['status' => $invalid->status(), 'json' => $invalid->json()];

    // Confirmation options (with the user's credentials allowed).
    $confirm = $this->getJson('/passkeys/confirm/options')->assertOk();
    $out['confirm_options_response'] = $confirm->json();
    $out['confirm_options_session'] = session('passkey.verification_options');
    $assertion = $auth->assert($confirm->json('options'), $user->getPasskeyUserHandle());
    $out['confirm_assertion'] = json_decode(json_encode($assertion), true);
    $confirmed = $this->postJson('/passkeys/confirm', ['credential' => $assertion]);
    $out['confirm_store'] = ['status' => $confirmed->status(), 'json' => $confirmed->json()];
    $out['after_confirm'] = $passkey->fresh()->credential;

    // Sign in (discoverable, no allowCredentials).
    auth()->logout();
    $this->flushSession();
    app('auth')->forgetGuards();
    $login = $this->getJson('/passkeys/login/options')->assertOk();
    $out['login_options_response'] = $login->json();
    $out['login_options_session'] = session('passkey.verification_options');
    $assertion = $auth->assert($login->json('options'), $user->getPasskeyUserHandle());
    $out['login_assertion'] = json_decode(json_encode($assertion), true);
    $out['before_login'] = $passkey->fresh()->credential;
    $signedIn = $this->postJson('/passkeys/login', ['credential' => $assertion, 'remember' => true]);
    $out['login_store'] = ['status' => $signedIn->status(), 'json' => $signedIn->json()];
    $out['after_login'] = $passkey->fresh()->credential;
    $out['after_login_raw'] = $passkey->fresh()->getRawOriginal('credential');

    // Unknown credential, and no options in the session.
    auth()->logout();
    $this->flushSession();
    app('auth')->forgetGuards();
    $noSession = $this->postJson('/passkeys/login', ['credential' => $assertion]);
    $out['login_no_session'] = ['status' => $noSession->status(), 'json' => $noSession->json()];
    $this->getJson('/passkeys/login/options');
    $unknown = $assertion;
    $unknown['id'] = $unknown['rawId'] = 'dW5rbm93bg';
    $res = $this->postJson('/passkeys/login', ['credential' => $unknown]);
    $out['login_unknown'] = ['status' => $res->status(), 'json' => $res->json()];
    $this->getJson('/passkeys/login/options');
    $res = $this->postJson('/passkeys/login', ['credential' => ['id' => 'x', 'rawId' => 'x', 'type' => 'public-key', 'response' => ['a' => 'b']]]);
    $out['login_bad_format'] = ['status' => $res->status(), 'json' => $res->json()];

    // Deleting.
    $this->actingAs($user)->withSession(['auth.password_confirmed_at' => time()]);
    $res = $this->deleteJson('/user/passkeys/'.$other->id);
    $out['destroy'] = ['status' => $res->status(), 'json' => $res->json()];

    $out['well_known'] = $this->getJson('/.well-known/passkey-endpoints')->json();

    passkeys_probe_dump('passkeys', $out);
    expect(true)->toBeTrue();
});

function passkeys_probe_registered(SoftAuthenticator $auth, User $user, Passkey $passkey): void
{
    $passkey->forceFill(['credential' => [
        'publicKeyCredentialId' => Base64UrlSafe::encodeUnpadded($auth->credentialId), 'type' => 'public-key', 'transports' => [],
        'attestationType' => 'none', 'trustPath' => [], 'aaguid' => '00000000-0000-0000-0000-000000000000',
        'credentialPublicKey' => Base64UrlSafe::encodeUnpadded($auth->cose()), 'userHandle' => Base64UrlSafe::encodeUnpadded($user->getPasskeyUserHandle()), 'counter' => $auth->counter,
    ], 'credential_id' => Base64UrlSafe::encodeUnpadded($auth->credentialId)])->save();
}

test('passkeys failures', function () {
    $out = [];
    $user = User::factory()->create(['name' => 'Sam', 'email' => 'sam@example.com']);
    $auth = new SoftAuthenticator(config('passkeys.relying_party_id'), config('app.url'));
    $passkey = Passkey::query()->forceCreate(['user_id' => $user->id, 'name' => 'Laptop', 'credential_id' => 'x', 'credential' => []]);
    passkeys_probe_registered($auth, $user, $passkey);
    $handle = $user->getPasskeyUserHandle();

    $attempt = function (string $name, callable $mutate, string $origin = null) use (&$out, $auth, $handle) {
        auth()->logout();
        $this->flushSession();
        app('auth')->forgetGuards();
        $options = $this->getJson('/passkeys/login/options')->json('options');
        $before = $auth->origin;
        if ($origin) {
            $auth->origin = $origin;
        }
        $assertion = $mutate($auth->assert($options, $handle));
        $auth->origin = $before;
        $res = $this->postJson('/passkeys/login', ['credential' => $assertion]);
        $out[$name] = ['status' => $res->status(), 'json' => $res->json(), 'session_options_left' => session()->has('passkey.verification_options'), 'authenticated' => auth()->check()];
    };

    $attempt('tampered_signature', function ($a) {
        $sig = Base64UrlSafe::decodeNoPadding($a['response']['signature']);
        $sig[10] = chr(ord($sig[10]) ^ 1);
        $a['response']['signature'] = Base64UrlSafe::encodeUnpadded($sig);

        return $a;
    });
    $attempt('wrong_origin', fn ($a) => $a, 'https://evil.test');
    $attempt('other_user_handle', function ($a) {
        $a['response']['userHandle'] = Base64UrlSafe::encodeUnpadded(str_repeat('z', 32));

        return $a;
    });
    $attempt('missing_user_handle', function ($a) {
        unset($a['response']['userHandle']);

        return $a;
    });
    $out['after_missing_user_handle'] = $passkey->fresh()->credential;
    $auth->counter -= 1; // replays the counter value just stored
    $attempt('counter_not_advanced', fn ($a) => $a);
    $auth->counter += 5;

    // Attestation posted to login.
    auth()->logout();
    $this->flushSession();
    $this->getJson('/passkeys/login/options');
    $res = $this->postJson('/passkeys/login', ['credential' => $auth->register(['challenge' => 'abc'])]);
    $out['attestation_to_login'] = ['status' => $res->status(), 'json' => $res->json()];

    // Non-JSON login and a 2FA user.
    $user->forceFill(['two_factor_secret' => encrypt('JBSWY3DPEHPK3PXP'), 'two_factor_confirmed_at' => now()])->save();
    auth()->logout();
    $this->flushSession();
    app('auth')->forgetGuards();
    $options = $this->getJson('/passkeys/login/options')->json('options');
    $res = $this->post('/passkeys/login', ['credential' => $auth->assert($options, $handle)]);
    $out['login_html_two_factor_user'] = ['status' => $res->status(), 'location' => $res->headers->get('Location'), 'authenticated' => auth()->check(), 'session_login_id' => session('login.id'), 'has_remember_cookie' => collect($res->headers->getCookies())->contains(fn ($c) => str_starts_with($c->getName(), 'remember_web_'))];

    // Logged in: guest routes redirect.
    $res = $this->getJson('/passkeys/login/options');
    $out['login_options_when_signed_in'] = ['status' => $res->status(), 'location' => $res->headers->get('Location')];

    // Confirm with someone else's passkey.
    $other = User::factory()->create();
    $theirs = new SoftAuthenticator(config('passkeys.relying_party_id'), config('app.url'));
    $theirKey = Passkey::query()->forceCreate(['user_id' => $other->id, 'name' => 'Phone', 'credential_id' => 'y', 'credential' => []]);
    passkeys_probe_registered($theirs, $other, $theirKey);
    $this->actingAs($user);
    $options = $this->getJson('/passkeys/confirm/options')->json('options');
    $res = $this->postJson('/passkeys/confirm', ['credential' => $theirs->assert($options, $other->getPasskeyUserHandle())]);
    $out['confirm_other_users_passkey'] = ['status' => $res->status(), 'json' => $res->json()];
    $options = $this->getJson('/passkeys/confirm/options')->json('options');
    $res = $this->post('/passkeys/confirm', ['credential' => $auth->assert($options, $handle)]);
    $out['confirm_html'] = ['status' => $res->status(), 'location' => $res->headers->get('Location'), 'confirmed_at_set' => session()->has('auth.password_confirmed_at')];

    // Registration failures.
    $this->actingAs($user)->withSession(['auth.password_confirmed_at' => time()]);
    $options = $this->getJson('/user/passkeys/options')->json('options');
    $dupe = new SoftAuthenticator(config('passkeys.relying_party_id'), config('app.url'));
    $dupe->credentialId = $auth->credentialId;
    $res = $this->postJson('/user/passkeys', ['name' => 'Again', 'credential' => $dupe->register($options)]);
    $out['register_duplicate'] = ['status' => $res->status(), 'json' => $res->json()];
    $options = $this->getJson('/user/passkeys/options')->json('options');
    $res = $this->postJson('/user/passkeys', ['name' => 'Wrong', 'credential' => $auth->assert($options, $handle)]);
    $out['register_with_assertion'] = ['status' => $res->status(), 'json' => $res->json()];
    $options = $this->getJson('/user/passkeys/options')->json('options');
    $wrongChallenge = (new SoftAuthenticator(config('passkeys.relying_party_id'), config('app.url')))->register(['challenge' => 'AAAA']);
    $res = $this->postJson('/user/passkeys', ['name' => 'Wrong', 'credential' => $wrongChallenge]);
    $out['register_wrong_challenge'] = ['status' => $res->status(), 'json' => $res->json()];
    $options = $this->getJson('/user/passkeys/options')->json('options');
    $packed = (new SoftAuthenticator(config('passkeys.relying_party_id'), config('app.url')))->register($options);
    $att = (new CBOR\Decoder)->decode(new CBOR\StringStream(Base64UrlSafe::decodeNoPadding($packed['response']['attestationObject'])))->normalize();
    $packed['response']['attestationObject'] = Base64UrlSafe::encodeUnpadded((string) MapObject::create()
        ->add(TextStringObject::create('fmt'), TextStringObject::create('packed'))
        ->add(TextStringObject::create('attStmt'), MapObject::create())
        ->add(TextStringObject::create('authData'), ByteStringObject::create($att['authData'])));
    $res = $this->postJson('/user/passkeys', ['name' => 'Packed', 'credential' => $packed]);
    $out['register_packed'] = ['status' => $res->status(), 'json' => $res->json(), 'session_options_left' => session()->has('passkey.registration_options')];
    $options = $this->getJson('/user/passkeys/options')->json('options');
    $res = $this->post('/user/passkeys', ['name' => 'Html', 'credential' => (new SoftAuthenticator(config('passkeys.relying_party_id'), config('app.url')))->register($options)]);
    $out['register_html'] = ['status' => $res->status(), 'location' => $res->headers->get('Location'), 'status_flash' => session('status')];

    // Deleting someone else's, and the HTML branch.
    $res = $this->deleteJson('/user/passkeys/'.$theirKey->id);
    $out['destroy_other'] = ['status' => $res->status(), 'json' => $res->json()];
    $res = $this->delete('/user/passkeys/'.$passkey->id);
    $out['destroy_html'] = ['status' => $res->status(), 'location' => $res->headers->get('Location'), 'status_flash' => session('status')];

    passkeys_probe_dump('passkeys-failures', $out);
    expect(true)->toBeTrue();
});
