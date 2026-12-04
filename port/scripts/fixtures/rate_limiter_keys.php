<?php
// RateLimiter::cleanRateLimiterKey() and the throttle key shapes, from Laravel.
//   port/oracle/run.sh php port/scripts/fixtures/rate_limiter_keys.php > next/tests/fixtures/laravel/rate_limiter.json
require __DIR__.'/../../../vendor/autoload.php';

use Illuminate\Cache\ArrayStore;
use Illuminate\Cache\RateLimiter;
use Illuminate\Cache\Repository;

$limiter = new RateLimiter(new Repository(new ArrayStore));
$keys = ['jane@example.com|127.0.0.1', 'a&b', '<x>', '"q"', "o'neil", 'café', 'Ärger ß', 'x²', "nb\u{00a0}sp", '日本', '&amp;', 'plain', "two-factor|o'neil"];
$clean = [];
foreach ($keys as $k) {
    $clean[] = ['key' => $k, 'clean' => $limiter->cleanRateLimiterKey($k), 'twice' => $limiter->cleanRateLimiterKey($limiter->cleanRateLimiterKey($k))];
}
echo json_encode([
    'clean' => $clean,
    'named_key_example' => ['limiter' => 'login', 'by' => 'jane@example.com|127.0.0.1', 'key' => md5('login'.'jane@example.com|127.0.0.1')],
], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n";
