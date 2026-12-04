<?php

/**
 * Route metadata the route:list JSON lacks: registration order (match order),
 * `where` constraints, binding fields, defaults and the domain pattern.
 *
 *   ORACLE_ENV="-e APP_ENV=production -e DB_CONNECTION=sqlite -e DB_DATABASE=:memory: -e SERVEROS_EDITION=self-hosted" \
 *     port/oracle/run.sh php port/scripts/route_meta.php > port/manifest/route_meta-self-hosted.json
 */

declare(strict_types=1);

use Illuminate\Contracts\Console\Kernel as ConsoleKernel;

$root = dirname(__DIR__, 2);
chdir($root);
require $root.'/vendor/autoload.php';
$app = require $root.'/bootstrap/app.php';
$app->make(ConsoleKernel::class)->bootstrap();
// Route files are loaded by the RouteServiceProvider during boot.
$routes = app('router')->getRoutes();

/** @return array<string, string> */
function bindings(Illuminate\Routing\Route $route): array
{
    $out = [];
    try {
        foreach ($route->signatureParameters(['subClass' => Illuminate\Contracts\Routing\UrlRoutable::class]) as $param) {
            $class = Illuminate\Support\Reflector::getParameterClassName($param);
            if ($class !== null) {
                $out[$param->getName()] = $class;
            }
        }
    } catch (Throwable $e) {
        $out['__error'] = $e->getMessage();
    }

    return $out;
}

$out = [];
foreach ($routes->getRoutes() as $i => $route) {
    $out[] = [
        'order' => $i,
        'methods' => $route->methods(),
        'uri' => $route->uri(),
        'domain' => $route->getDomain(),
        'name' => $route->getName(),
        'action' => $route->getActionName(),
        'wheres' => (object) $route->wheres,
        'binding_fields' => (object) $route->bindingFields(),
        'defaults' => (object) $route->defaults,
        'without_middleware' => $route->excludedMiddleware(),
        'scope_bindings' => $route->enforcesScopedBindings(),
        // Implicit model bindings: parameters type-hinted with a UrlRoutable (Eloquent model) class.
        'model_bindings' => (object) bindings($route),
    ];
}
echo json_encode(['edition' => config('serveros.edition', env('SERVEROS_EDITION')), 'count' => count($out), 'routes' => $out], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES)."\n";
