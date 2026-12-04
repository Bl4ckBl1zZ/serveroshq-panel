<?php
/*
 * Signed URL fixtures: URLs Laravel signs (frozen clock) and validation verdicts.
 *   ORACLE_ENV="-e APP_KEY=base64:xemUQEJt2rk3fJUE9BbIKLYxaOwqNX9LZVc3oLWKWO0= -e APP_URL=https://serveros.test \
 *     -e APP_NAME=ServerOS -e DB_CONNECTION=sqlite -e DB_DATABASE=:memory: \
 *     -e APP_PREVIOUS_KEYS=base64:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=" \
 *   port/oracle/run.sh php port/scripts/fixtures/signed_urls.php > next/tests/fixtures/laravel/signed_urls.json
 * No .env is read; SERVEROS_EDITION is left at its default (self-hosted).
 */
require __DIR__.'/../../../vendor/autoload.php';

use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\URL;

$app = require __DIR__.'/../../../bootstrap/app.php';
$app->loadEnvironmentFrom('.env.port-fixture-none');
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$now = '2026-12-03T10:00:00Z';
Carbon::setTestNow(Carbon::parse($now));

$env = [];
foreach (['APP_KEY', 'APP_URL', 'APP_NAME', 'APP_PREVIOUS_KEYS', 'SERVEROS_EDITION', 'DASHBOARD_DOMAIN'] as $k) {
    $env[$k] = getenv($k) === false ? null : getenv($k);
}

$generated = [];
$gen = function (string $label, string $method, array $args) use (&$generated) {
    $generated[] = ['label' => $label, 'method' => $method, 'args' => $args, 'url' => URL::{$method}(...$args)];
};

// Email verification, as AppServiceProvider::configureAccountEmails builds it.
$gen('verification.verify, 60 minutes', 'temporarySignedRoute', ['verification.verify', 3600, ['id' => 42, 'hash' => sha1('jane@example.com')]]);
$gen('verification.verify, 1 minute', 'temporarySignedRoute', ['verification.verify', 60, ['id' => 7, 'hash' => sha1('a@b.co')]]);
// Unsubscribes::url
$gen('unsubscribe, email only', 'signedRoute', ['unsubscribe', ['email' => 'jane@example.com']]);
$gen('unsubscribe, list and workspace', 'signedRoute', ['unsubscribe', ['email' => 'jane@example.com', 'list' => 'alerts', 'workspace' => 12]]);
$gen('unsubscribe, awkward email', 'signedRoute', ['unsubscribe', ['email' => "o'brien+tag!*(x)@ex ample.com", 'list' => 'summary']]);
$gen('unsubscribe, unicode email', 'signedRoute', ['unsubscribe', ['email' => 'jöhn@exämple.com']]);
$gen('unsubscribe, keys ksorted', 'signedRoute', ['unsubscribe', ['workspace' => 3, 'list' => 'trial', 'email' => 'z@x.io']]);
$gen('unsubscribe, expiring', 'signedRoute', ['unsubscribe', ['email' => 'jane@example.com'], 600]);
$gen('unsubscribe, relative', 'signedRoute', ['unsubscribe', ['email' => 'jane@example.com'], null, false]);
$gen('verification.verify, relative and expiring', 'temporarySignedRoute', ['verification.verify', 3600, ['id' => 1, 'hash' => 'abc'], false]);

$check = function (string $url, bool $absolute = true, array $ignore = []) {
    $r = Request::create($url);
    return [
        'url' => $url,
        'absolute' => $absolute,
        'ignore' => $ignore,
        'correct' => URL::hasCorrectSignature($r, $absolute, $ignore),
        'not_expired' => URL::signatureHasNotExpired($r),
        'valid' => URL::hasValidSignature($r, $absolute, $ignore),
    ];
};

$first = $generated[0]['url'];
$unsub = $generated[2]['url'];
$relative = $generated[8]['url'];

// Signed with the previous key, as a link mailed before a key rotation.
$previous = explode(',', (string) getenv('APP_PREVIOUS_KEYS'))[0];
$current = config('app.key');
config(['app.key' => $previous]);
$oldLink = URL::signedRoute('unsubscribe', ['email' => 'old@example.com']);
config(['app.key' => $current]);

$validations = [
    $check($first),
    $check($unsub),
    $check($unsub.'&utm_source=mail'),
    $check($unsub.'&utm_source=mail', true, ['utm_source']),
    $check(str_replace('jane', 'john', $unsub)),
    $check(str_replace('https://', 'http://', $unsub)),
    $check(preg_replace('/signature=[0-9a-f]+/', 'signature=deadbeef', $unsub)),
    $check(str_replace('serveros.test', 'serveros.test:8443', $unsub)),
    $check('https://serveros.test'.$relative, false),
    $check('https://other.example'.$relative, false),
    $check('https://serveros.test'.$relative, true),
    $check($oldLink),
    $check($unsub.'&signature[]=x'),
    $check(preg_replace('/\?/', '/?', $unsub, 1)),
    $check('https://serveros.test/unsubscribe?email=x&expires=abc&signature=00'),
];

Carbon::setTestNow(Carbon::parse($now)->addSeconds(3601));
$later = [$check($first), $check($generated[1]['url']), $check($unsub)];
Carbon::setTestNow(Carbon::parse($now)->addSeconds(3600));
$atExpiry = [$check($first)];

echo json_encode([
    'env' => $env,
    'now' => $now,
    'old_key_link' => $oldLink,
    'generated' => $generated,
    'validations' => $validations,
    'after_3601s' => $later,
    'at_3600s' => $atExpiry,
], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n";
