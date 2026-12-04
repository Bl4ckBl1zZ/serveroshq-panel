<?php
// Regenerate: port/oracle/run.sh php port/scripts/fixtures/http/error_pages.php > next/tests/fixtures/http/error_pages.json
// What Laravel answers for HTTP errors: JSON bodies, the errors/Error page props, api/v1 errors.
putenv('APP_ENV=testing'); putenv('APP_URL=https://serveros.test'); putenv('APP_DOMAIN=serveros.test');
putenv('DB_CONNECTION=sqlite'); putenv('DB_DATABASE=:memory:'); putenv('SESSION_DRIVER=array'); putenv('CACHE_STORE=array');
putenv('SERVEROS_EDITION=cloud'); putenv('APP_DEBUG=false'); putenv('DAEMON_INSTALL_READY=false'); putenv('INERTIA_SSR_ENABLED=false');
require __DIR__.'/../../../../vendor/autoload.php';
$app = require __DIR__.'/../../../../bootstrap/app.php';
$kernel = $app->make(Illuminate\Contracts\Http\Kernel::class);
$app->make(Illuminate\Contracts\Console\Kernel::class)->call('migrate', ['--force' => true]);
Illuminate\Support\Facades\Route::middleware('web')->get('test/forbidden', fn () => abort(403));
Illuminate\Support\Facades\Route::middleware('web')->get('test/teapot', fn () => abort(429));
Illuminate\Support\Facades\Route::middleware('web')->get('test/boom', fn () => throw new RuntimeException('boom'));
app('router')->getRoutes()->refreshNameLookups();
$out = [];
foreach ([
    ['GET', '/test/forbidden', 'json'], ['GET', '/test/forbidden', 'html'], ['GET', '/test/teapot', 'json'],
    ['GET', '/test/boom', 'json'], ['GET', '/test/boom', 'inertia'], ['GET', '/no-such-page-here', 'json'], ['GET', '/no-such-page-here', 'inertia'],
    ['GET', '/api/v1/no-such-thing', 'html'], ['POST', '/locale', 'inertia'],
] as [$method, $uri, $kind]) {
    $server = ['HTTP_HOST' => 'serveros.test', 'HTTPS' => 'on'];
    if ($kind === 'json') $server['HTTP_ACCEPT'] = 'application/json';
    if ($kind === 'inertia') { $server['HTTP_X_INERTIA'] = 'true'; $server['HTTP_ACCEPT'] = 'text/html, application/xhtml+xml'; }
    $req = Illuminate\Http\Request::create('https://serveros.test'.$uri, $method, [], [], [], $server);
    $res = $kernel->handle($req);
    $body = $res->getContent();
    $json = json_decode($body, true);
    $out[] = ['method' => $method, 'uri' => $uri, 'kind' => $kind, 'status' => $res->getStatusCode(), 'json' => $json];
    $kernel->terminate($req, $res);
}
echo json_encode($out, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE), "\n";
