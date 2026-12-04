<?php
/**
 * Laravel side of the cookie/auth compatibility fixtures (see node-values.ts).
 * Run in the oracle: ORACLE_ENV="-e APP_KEY=base64:..." port/oracle/run.sh php next/tests/fixtures/http/make-fixtures.php
 * Writes laravel-cookies.json next to this file.
 */

use Illuminate\Auth\SessionGuard;
use Illuminate\Cookie\CookieValuePrefix;
use Illuminate\Support\Facades\Auth;

require __DIR__.'/../../../../vendor/autoload.php';
$app = require __DIR__.'/../../../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$encrypter = app('encrypter');
$encryptCookie = fn (string $name, string $value) => $encrypter->encrypt(CookieValuePrefix::create($name, $encrypter->getKey()).$value, false);
$decryptCookie = function (string $name, string $value) use ($encrypter) {
    $plain = $encrypter->decrypt($value, false);

    return CookieValuePrefix::validate($name, $plain, $encrypter->getAllKeys());
};

$guard = Auth::guard('web');
$guardHash = sha1(SessionGuard::class);
$passwordHash = '$2y$04$abcdefghijklmnopqrstuuX3vZ6ZbHl3rjF0O1ITmIwI1gW1aB2Cy';
$rememberToken = str_repeat('T', 60);
$recaller = '42|'.$rememberToken.'|'.$guard->hashPasswordForCookie($passwordHash);

$sessionId = 'LaravelMadeSessionId0123456789abcdefghij';
$csrf = 'LaravelMadeCsrfToken0123456789abcdefghi';

$node = json_decode((string) file_get_contents(__DIR__.'/node-values.json'), true);

$out = [
    'app_key' => config('app.key'),
    'session_cookie_name' => config('session.cookie'),
    'guard_hash' => $guardHash,
    'login_key' => $guard->getName(),
    'recaller_name' => $guard->getRecallerName(),
    'laravel' => [
        'session' => ['name' => 'serveros-session', 'plain' => $sessionId, 'value' => $encryptCookie('serveros-session', $sessionId)],
        'xsrf' => ['name' => 'XSRF-TOKEN', 'plain' => $csrf, 'value' => $encryptCookie('XSRF-TOKEN', $csrf)],
        'remember' => [
            'name' => $guard->getRecallerName(),
            'plain' => $recaller,
            'value' => $encryptCookie($guard->getRecallerName(), $recaller),
            'user_id' => 42,
            'remember_token' => $rememberToken,
            'password_hash' => $passwordHash,
            'hash_for_cookie' => $guard->hashPasswordForCookie($passwordHash),
        ],
        // A cookie made for another name must not validate under this one.
        'wrong_name' => ['name' => 'serveros-session', 'value' => $encryptCookie('other-cookie', $sessionId)],
    ],
    // What Laravel reads from the cookies the TypeScript port made.
    'node_decrypted_by_laravel' => array_map(fn ($c) => ['name' => $c['name'], 'value' => $c['value'], 'laravel_plain' => $decryptCookie($c['name'], $c['value'])], $node),
    // A session payload as DatabaseSessionHandler stores it with serialization 'json'.
    'session_payload' => base64_encode(json_encode([
        '_token' => $csrf,
        '_previous' => ['url' => 'http://localhost/dashboard', 'route' => 'dashboard'],
        '_flash' => ['old' => [], 'new' => []],
        'login_web_'.$guardHash => 42,
    ])),
];

file_put_contents(__DIR__.'/laravel-cookies.json', json_encode($out, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES)."\n");
echo "wrote laravel-cookies.json\n";
