<?php
// Crypto fixtures made by PHP (encrypter, serialize, bcrypt, hash_hmac, cookie prefix, passkey handle).
//   ORACLE_ENV="-e APP_KEY=... -e APP_PREVIOUS_KEYS=..." port/oracle/run.sh php port/scripts/fixtures/crypto_php.php
// The key and previous key are fixed so the stored payloads stay decryptable.
require __DIR__.'/../../../vendor/autoload.php';

use Illuminate\Cookie\CookieValuePrefix;
use Illuminate\Encryption\Encrypter;

const APP_KEY = 'base64:xemUQEJt2rk3fJUE9BbIKLYxaOwqNX9LZVc3oLWKWO0=';
const PREVIOUS_KEY = 'base64:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=';

$bytes = fn (string $k) => base64_decode(substr($k, 7));
$current = new Encrypter($bytes(APP_KEY), 'AES-256-CBC');
$old = new Encrypter($bytes(PREVIOUS_KEY), 'AES-256-CBC');

// ---- serialize ----
$values = [
    'string' => 'hello',
    'empty string' => '',
    'multibyte string' => 'Grüße 日本 😀',
    'quotes and semicolons' => 'a"b;c:d}',
    'int' => 42,
    'zero' => 0,
    'negative int' => -17,
    'big int' => 9007199254740991,
    'float 0.1' => 0.1,
    'float 1.0' => 1.0,
    'float 1e25' => 1e25,
    'float -0.5' => -0.5,
    'float 0.00001' => 0.00001,
    'float 1.5e-7' => 1.5e-7,
    'float 123456789012345.67' => 123456789012345.67,
    'float 1e15' => 1e15,
    'float 1.0E+20' => 1e20,
    'float 3.14159' => 3.14159,
    'true' => true,
    'false' => false,
    'null' => null,
    'empty array' => [],
    'list' => ['a', 'b', 'c'],
    'assoc' => ['name' => 'web', 'port' => 8080, 'tls' => true],
    'nested' => ['machines' => [['id' => 1, 'tags' => ['a', 'b']], ['id' => 2, 'tags' => []]], 'meta' => ['n' => null]],
    'numeric string keys' => ['1' => 'one', '2' => 'two', 'x' => 'ex'],
    'list not from zero' => [1 => 'a', 2 => 'b'],
    'out of order int keys' => [5 => 'a', 'b' => 1, 3 => 'c'],
    'string key 01' => ['01' => 'x', '-1' => 'y'],
    'recovery codes json' => json_encode(['abcde-fghij', 'klmno-pqrst']),
];
$serialize = [];
foreach ($values as $label => $value) {
    $serialize[] = [
        'label' => $label,
        'serialized' => serialize($value),
        'json' => json_encode($value, JSON_PRESERVE_ZERO_FRACTION | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
        'is_float' => is_float($value),
    ];
}

// ---- encrypter (PHP made, TS must read) ----
$secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
$codes = ['Xb3kd9Lm2Q-aZ81pVr4Tc', 'Mn7yU2wqPs-Lk09dFh5Jb', 'Qe4rT6yU8i-Op1aS3dF5g'];
$encrypted = [
    ['label' => 'fortify two_factor_secret: encrypt($secret) (serialized)', 'payload' => $current->encrypt($secret), 'unserialize' => true, 'expected' => $secret],
    ['label' => 'fortify two_factor_recovery_codes: encrypt(json_encode($codes)) (serialized)', 'payload' => $current->encrypt(json_encode($codes)), 'unserialize' => true, 'expected' => json_encode($codes)],
    ['label' => 'encryptString (encrypted cast)', 'payload' => $current->encryptString('hook-token-123'), 'unserialize' => false, 'expected' => 'hook-token-123'],
    ['label' => 'encrypted:array cast: encrypt(json_encode($array), false)', 'payload' => $current->encrypt(json_encode(['token' => 'abc', 'zone' => 7]), false), 'unserialize' => false, 'expected' => json_encode(['token' => 'abc', 'zone' => 7])],
    ['label' => 'encrypt(array) serialized', 'payload' => $current->encrypt(['a' => 1, 'b' => [true, null, 'x']]), 'unserialize' => true, 'expected' => ['a' => 1, 'b' => [true, null, 'x']]],
    ['label' => 'encrypt(int) serialized', 'payload' => $current->encrypt(123), 'unserialize' => true, 'expected' => 123],
    ['label' => 'multibyte encryptString', 'payload' => $current->encryptString('Grüße 日本 😀'), 'unserialize' => false, 'expected' => 'Grüße 日本 😀'],
    ['label' => 'empty encryptString', 'payload' => $current->encryptString(''), 'unserialize' => false, 'expected' => ''],
    ['label' => 'long encryptString (several blocks)', 'payload' => $current->encryptString(str_repeat('0123456789abcdef', 20).'!'), 'unserialize' => false, 'expected' => str_repeat('0123456789abcdef', 20).'!'],
    ['label' => 'made with the previous key (APP_PREVIOUS_KEYS)', 'payload' => $old->encryptString('rotated'), 'unserialize' => false, 'expected' => 'rotated'],
    ['label' => 'made with the previous key, serialized', 'payload' => $old->encrypt($secret), 'unserialize' => true, 'expected' => $secret],
];
$decodedShape = json_decode(base64_decode($encrypted[0]['payload']), true);

// ---- bcrypt ----
$bcrypt = [];
foreach ([4, 10, 12] as $cost) {
    $bcrypt[] = ['password' => 'password', 'hash' => password_hash('password', PASSWORD_BCRYPT, ['cost' => $cost]), 'cost' => $cost];
}
$bcrypt[] = ['password' => 'Grüße 日本 😀 long password', 'hash' => password_hash('Grüße 日本 😀 long password', PASSWORD_BCRYPT, ['cost' => 4]), 'cost' => 4];
$algo = [];
$sample = password_hash('x', PASSWORD_BCRYPT, ['cost' => 4]);
foreach (['$2y$' => $sample, '$2a$' => '$2a$'.substr($sample, 4), '$2b$' => '$2b$'.substr($sample, 4), 'argon2id' => password_hash('x', PASSWORD_ARGON2ID), 'plain' => 'not-a-hash', 'md5' => md5('x')] as $label => $h) {
    $info = password_get_info($h);
    $algo[] = ['label' => $label, 'hash' => $h, 'algoName' => $info['algoName'], 'verify_x' => password_verify('x', $h), 'needs_rehash_cost4' => password_needs_rehash($h, PASSWORD_BCRYPT, ['cost' => 4])];
}

// ---- hash_hmac and friends ----
$hmac = [];
foreach ([['sha256', 'hello', APP_KEY], ['sha256', 'session-id-abc', APP_KEY], ['sha1', 'serveros-sessionv2', $bytes(APP_KEY)], ['sha256', '', 'k'], ['md5', 'Grüße', 'key'], ['sha512', 'data', 'key']] as [$a, $d, $k]) {
    $hmac[] = ['algo' => $a, 'data' => $d, 'key_b64' => base64_encode($k), 'hex' => hash_hmac($a, $d, $k), 'binary_b64' => base64_encode(hash_hmac($a, $d, $k, true))];
}
$hashes = [];
foreach ([['sha256', 'sos_abc'], ['sha1', 'abc'], ['md5', 'Grüße'], ['sha512', ''], ['sha256', '']] as [$a, $d]) {
    $hashes[] = ['algo' => $a, 'data' => $d, 'hex' => hash($a, $d)];
}

echo json_encode([
    'app_key' => APP_KEY,
    'previous_key' => PREVIOUS_KEY,
    'serialize' => $serialize,
    'encrypted' => $encrypted,
    'payload_keys' => array_keys($decodedShape),
    'payload_tag' => $decodedShape['tag'],
    'bcrypt' => $bcrypt,
    'password_get_info' => $algo,
    'hash_hmac' => $hmac,
    'hash' => $hashes,
    'cookie_value_prefix' => [
        ['name' => 'serveros-session', 'prefix' => CookieValuePrefix::create('serveros-session', $bytes(APP_KEY))],
        ['name' => 'XSRF-TOKEN', 'prefix' => CookieValuePrefix::create('XSRF-TOKEN', $bytes(APP_KEY))],
        ['name' => 'remember_web_59ba36addc2b2f9401580f014c7f58ea4e30989d', 'prefix' => CookieValuePrefix::create('remember_web_59ba36addc2b2f9401580f014c7f58ea4e30989d', $bytes(APP_KEY))],
    ],
    'passkey_user_handle' => [
        ['id' => 1, 'secret' => APP_KEY, 'handle_b64' => base64_encode(hash_hmac('sha256', 'users|1', APP_KEY, true))],
        ['id' => 42, 'secret' => APP_KEY, 'handle_b64' => base64_encode(hash_hmac('sha256', 'users|42', APP_KEY, true))],
        ['id' => 42, 'secret' => 'pinned-secret', 'handle_b64' => base64_encode(hash_hmac('sha256', 'users|42', 'pinned-secret', true))],
    ],
    'session_id_display' => [
        ['id' => 'Zx8sJk2mQ0pL4vN6bT1cR9yW3eU5iO7aD2fG8hK0', 'shown' => substr(hash_hmac('sha256', 'Zx8sJk2mQ0pL4vN6bT1cR9yW3eU5iO7aD2fG8hK0', APP_KEY), 0, 32)],
    ],
], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION)."\n";
