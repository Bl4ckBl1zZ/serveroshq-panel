<?php
// Step 2 of the "PHP reads ours" fixture: PHP decrypts, password_verify()s and
// unserialize()s what crypto_ts.ts made, and records its verdicts next to the input.
require __DIR__.'/../../../vendor/autoload.php';

use Illuminate\Encryption\Encrypter;

$in = json_decode(file_get_contents($argv[1]), true);
$enc = new Encrypter(base64_decode(substr($in['app_key'], 7)), 'AES-256-CBC');

foreach ($in['encrypted'] as &$e) {
    try {
        $plain = $enc->decrypt($e['payload'], $e['unserialize']);
        $e['php_decrypted'] = $plain;
        $e['php_ok'] = $plain === $e['expected'] || (is_array($plain) && json_encode($plain) === json_encode($e['expected']));
    } catch (Throwable $t) {
        $e['php_error'] = $t->getMessage();
        $e['php_ok'] = false;
    }
}
foreach ($in['bcrypt'] as &$b) {
    $b['php_verify'] = password_verify($b['password'], $b['hash']);
    $b['php_verify_wrong'] = password_verify($b['password'].'x', $b['hash']);
    $b['php_algo'] = password_get_info($b['hash'])['algoName'];
}
foreach ($in['serialized'] as &$s) {
    $value = @unserialize($s['serialized']);
    $s['php_ok'] = $value !== false || $s['serialized'] === 'b:0;';
    $s['php_reserialized'] = serialize($value);
    $s['php_json'] = json_encode($value, JSON_PRESERVE_ZERO_FRACTION | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
}

echo json_encode($in, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION)."\n";
