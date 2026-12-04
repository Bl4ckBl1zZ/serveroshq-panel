<?php
// route() for a path parameter and a query value holding each printable ASCII character (and
// two non-ASCII ones), for next/tests/fixtures/laravel/route_encoding.json:
//   port/oracle/run.sh php port/oracle/probes/route_encoding.php > next/tests/fixtures/laravel/route_encoding.json
require __DIR__.'/../../../vendor/autoload.php';
$app = require __DIR__.'/../../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
config(['app.url' => 'https://serveros.test']);
app('url')->forceRootUrl('https://serveros.test');
Illuminate\Support\Facades\Route::get('probe-encoding/{value}', fn () => '')->name('probe.encoding');
app('router')->getRoutes()->refreshNameLookups();
$out = [];
$chars = array_map('chr', range(0x20, 0x7E));
$chars[] = 'é';
$chars[] = '日本';
foreach ($chars as $c) {
    $value = "a{$c}b";
    $out[] = ['value' => $value, 'url' => route('probe.encoding', ['value' => $value, 'q' => $value, $c === ' ' ? 'k y' : 'key' => 'v'], false)];
}
echo json_encode($out, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n";
