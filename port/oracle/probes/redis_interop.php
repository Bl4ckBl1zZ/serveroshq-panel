<?php
// Laravel's side of the Redis interop check (port/oracle/probes/redis_interop.sh runs it):
//   write  puts cache values, takes a lock and queues a job the way the PHP panel does;
//   read   prints what the Next port wrote (cache values, its lock, its queue size) as JSON.
// Connects with the REDIS_* / CACHE_PREFIX env the script passes.
require __DIR__.'/../../../vendor/autoload.php';
$app = require __DIR__.'/../../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Queue;

$mode = $argv[1] ?? 'read';
$cache = Cache::store('redis');

if ($mode === 'write') {
    $cache->put('php-string', 'from php', 600);
    $cache->put('php-number', 41, 600);
    $cache->increment('php-number');
    $cache->forever('php-array', ['name' => 'web-01', 'ports' => [80, 443], 'ok' => true]);
    $cache->lock('php-lock', 120, 'php-owner')->get();
    Queue::connection('redis')->push(new App\Jobs\SendNtfy('From PHP', 'queued by Laravel'));
    echo json_encode(['written' => true, 'size' => Queue::connection('redis')->size()])."\n";
    exit(0);
}

$lock = $cache->restoreLock('node-lock', 'node-owner');
echo json_encode([
    'string' => $cache->get('node-string'),
    'number' => $cache->get('node-number'),
    'incremented' => $cache->increment('node-number'),
    'array' => $cache->get('node-array'),
    'digits' => $cache->get('node-digits'),
    'node_lock_taken' => ! $cache->lock('node-lock', 10)->get(),
    'node_lock_released' => $lock->release(),
    'queue_size' => Queue::connection('redis')->size(),
    'queued_job' => json_decode((string) Illuminate\Support\Facades\Redis::connection()->lindex('queues:default', 0), true)['displayName'] ?? null,
], JSON_UNESCAPED_SLASHES)."\n";
