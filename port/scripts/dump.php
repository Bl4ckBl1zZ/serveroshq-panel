<?php

/**
 * Parity manifest dumper. Boots the Laravel app (console kernel) and writes
 * JSON describing it, using runtime reflection where possible.
 *
 *   port/oracle/run.sh php port/scripts/dump.php <kind> [out.json]
 *
 * kinds: models jobs commands schedule mail mcp_tools events middleware config_env all
 * (routes come from `php artisan route:list --json`, see generate.sh)
 */

declare(strict_types=1);

use Illuminate\Contracts\Console\Kernel as ConsoleKernel;
use Illuminate\Contracts\Http\Kernel as HttpKernel;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\Relation;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Event;

$root = dirname(__DIR__, 2);
chdir($root);
require $root.'/vendor/autoload.php';
$app = require $root.'/bootstrap/app.php';
$app->make(ConsoleKernel::class)->bootstrap();

function rel(string $path): string
{
    global $root;

    return str_starts_with($path, $root.'/') ? substr($path, strlen($root) + 1) : $path;
}

/** @return list<class-string> */
function classesIn(string $dir, string $ns): array
{
    global $root;
    $out = [];
    if (! is_dir("$root/$dir")) {
        return [];
    }
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator("$root/$dir", FilesystemIterator::SKIP_DOTS));
    foreach ($it as $file) {
        if ($file->getExtension() !== 'php') {
            continue;
        }
        $relPath = substr($file->getPathname(), strlen("$root/$dir") + 1, -4);
        $class = $ns.'\\'.str_replace('/', '\\', $relPath);
        if (class_exists($class) || interface_exists($class) || trait_exists($class) || enum_exists($class)) {
            $out[] = $class;
        }
    }
    sort($out);

    return $out;
}

function fileLine(string $class): string
{
    $r = new ReflectionClass($class);

    return rel((string) $r->getFileName()).':'.$r->getStartLine();
}

function methodSource(ReflectionMethod $m): string
{
    $lines = file((string) $m->getFileName());

    return implode('', array_slice($lines, $m->getStartLine() - 1, $m->getEndLine() - $m->getStartLine() + 1));
}

function propDefault(ReflectionClass $r, string $name): mixed
{
    if (! $r->hasProperty($name)) {
        return null;
    }
    $p = $r->getProperty($name);

    return $p->hasDefaultValue() ? $p->getDefaultValue() : null;
}

function dumpModels(): array
{
    $models = [];
    $relationNames = 'hasOne|hasMany|belongsTo|belongsToMany|hasOneThrough|hasManyThrough|morphTo|morphOne|morphMany|morphToMany|morphedByMany';
    foreach (classesIn('app/Models', 'App\\Models') as $class) {
        $r = new ReflectionClass($class);
        if (! $r->isSubclassOf(Model::class) || $r->isAbstract()) {
            continue;
        }
        /** @var Model $m */
        $m = $r->newInstanceWithoutConstructor();
        try {
            $m = new $class;
        } catch (Throwable) {
        }
        $casts = $m->getCasts();
        $sensitive = [];
        foreach ($casts as $attr => $cast) {
            if (preg_match('/encrypted|hashed|Encrypted|AsEncrypted/i', (string) $cast)) {
                $sensitive[$attr] = $cast;
            }
        }
        $relations = [];
        foreach ($r->getMethods(ReflectionMethod::IS_PUBLIC) as $method) {
            if ($method->class !== $class && ! str_starts_with($method->class, 'App\\')) {
                continue;
            }
            if ($method->getNumberOfRequiredParameters() > 0 || $method->isStatic()) {
                continue;
            }
            $type = $method->getReturnType();
            $typeName = $type instanceof ReflectionNamedType ? $type->getName() : null;
            $isRelType = $typeName && class_exists($typeName) && is_a($typeName, Relation::class, true);
            $src = methodSource($method);
            $srcRel = (bool) preg_match('/\$this->('.$relationNames.')\s*\(/', $src);
            if (! $isRelType && ! $srcRel) {
                continue;
            }
            $entry = ['name' => $method->getName(), 'type' => $typeName ? class_basename($typeName) : null, 'declared_in' => rel((string) $method->getFileName()).':'.$method->getStartLine()];
            if (! $isRelType) {
                $entry['untyped'] = true;
            }
            try {
                $relObj = $m->{$method->getName()}();
                if ($relObj instanceof Relation) {
                    $entry['type'] = class_basename($relObj);
                    $entry['related'] = get_class($relObj->getRelated());
                    foreach (['getForeignKeyName', 'getOwnerKeyName', 'getLocalKeyName', 'getQualifiedForeignPivotKeyName', 'getQualifiedRelatedPivotKeyName', 'getTable', 'getMorphType', 'getFirstKeyName', 'getSecondLocalKeyName'] as $getter) {
                        if (method_exists($relObj, $getter)) {
                            try {
                                $entry[lcfirst(substr($getter, 3))] = $relObj->{$getter}();
                            } catch (Throwable) {
                            }
                        }
                    }
                }
            } catch (Throwable $e) {
                $entry['error'] = $e->getMessage();
            }
            $relations[] = $entry;
        }
        $traits = array_values(array_map('class_basename', class_uses_recursive($class)));
        $customCasts = array_filter($casts, fn ($c) => is_string($c) && class_exists(explode(':', $c)[0]));
        if (isset($customCasts) && in_array(App\Casts\WorkflowGraph::class, array_map(fn ($c) => explode(':', $c)[0], $customCasts), true)) {
            foreach ($customCasts as $attr => $c) {
                if (str_starts_with($c, App\Casts\WorkflowGraph::class)) {
                    $sensitive[$attr] = $c.' (http node rules.url/body: "encrypted:" + Crypt::encryptString)';
                }
            }
        }
        if ($class === App\Models\User::class) {
            $sensitive['two_factor_secret'] = 'Fortify: Crypt::encrypt (PHP-serialized) outside casts';
            $sensitive['two_factor_recovery_codes'] = 'Fortify: Crypt::encrypt(json) (PHP-serialized) outside casts';
        }
        $hooks = [];
        foreach (['boot', 'booted', 'booting'] as $hm) {
            if ($r->hasMethod($hm) && $r->getMethod($hm)->class === $class) {
                $hooks[] = $hm.'() '.rel((string) $r->getFileName()).':'.$r->getMethod($hm)->getStartLine();
            }
        }
        foreach ($r->getAttributes() as $attr) {
            if (str_ends_with($attr->getName(), 'ObservedBy')) {
                $hooks[] = 'ObservedBy('.json_encode($attr->getArguments()).')';
            }
        }
        foreach ($r->getMethods() as $method) {
            if (str_starts_with($method->getName(), 'boot') && $method->getName() !== 'boot' && $method->isStatic()
                && str_starts_with($method->class, 'App\\') && in_array(substr($method->getName(), 4), array_map('class_basename', class_uses_recursive($class)), true)) {
                $hooks[] = 'trait '.$method->getName().'() '.rel((string) $method->getFileName()).':'.$method->getStartLine();
            }
        }
        $models[] = [
            'class' => $class,
            'file' => fileLine($class),
            'table' => $m->getTable(),
            'primaryKey' => $m->getKeyName(),
            'keyType' => $m->getKeyType(),
            'incrementing' => $m->getIncrementing(),
            'timestamps' => $m->usesTimestamps(),
            'connection' => $m->getConnectionName(),
            'fillable' => $m->getFillable(),
            'guarded' => $m->getGuarded(),
            'hidden' => $m->getHidden(),
            'appends' => propDefault($r, 'appends') ?? [],
            'with' => propDefault($r, 'with') ?? [],
            'casts' => $casts,
            'sensitive_casts' => (object) $sensitive,
            'custom_casts' => (object) $customCasts,
            'lifecycle_hooks' => $hooks,
            'traits' => $traits,
            'soft_deletes' => in_array('SoftDeletes', $traits, true),
            'prunable' => in_array('Prunable', $traits, true) || in_array('MassPrunable', $traits, true),
            'relations' => $relations,
        ];
    }

    return $models;
}

function dumpJobs(): array
{
    $out = [];
    foreach (classesIn('app/Jobs', 'App\\Jobs') as $class) {
        $r = new ReflectionClass($class);
        $ctor = $r->getConstructor();
        $out[] = [
            'class' => $class,
            'file' => fileLine($class),
            'interfaces' => array_values(array_map('class_basename', $r->getInterfaceNames())),
            'queued' => $r->implementsInterface(Illuminate\Contracts\Queue\ShouldQueue::class),
            'unique' => $r->implementsInterface(Illuminate\Contracts\Queue\ShouldBeUnique::class),
            'traits' => array_values(array_map('class_basename', class_uses_recursive($class))),
            'tries' => propDefault($r, 'tries'),
            'timeout' => propDefault($r, 'timeout'),
            'backoff' => propDefault($r, 'backoff'),
            'queue' => propDefault($r, 'queue'),
            'uniqueFor' => propDefault($r, 'uniqueFor'),
            'has_middleware' => $r->hasMethod('middleware') && $r->getMethod('middleware')->class === $class,
            'constructor' => $ctor ? array_map(fn (ReflectionParameter $p) => ($p->getType() ? $p->getType().' ' : '').'$'.$p->getName(), $ctor->getParameters()) : [],
        ];
    }

    return $out;
}

function dumpCommands(): array
{
    $out = [];
    foreach (Artisan::all() as $name => $command) {
        $class = get_class($command);
        $isClosure = $command instanceof Illuminate\Foundation\Console\ClosureCommand;
        if (! $isClosure && ! str_starts_with($class, 'App\\')) {
            continue;
        }
        $out[] = [
            'name' => $name,
            'class' => $isClosure ? 'closure (routes/console.php)' : $class,
            'file' => $isClosure ? 'routes/console.php' : fileLine($class),
            'synopsis' => $command->getSynopsis(),
            'description' => $command->getDescription(),
            'hidden' => $command->isHidden(),
            'dev_only' => str_starts_with($class, 'App\\Console\\Dev\\'),
        ];
    }
    usort($out, fn ($a, $b) => strcmp($a['name'], $b['name']));

    return $out;
}

function dumpSchedule(): array
{
    $schedule = app(Illuminate\Console\Scheduling\Schedule::class);
    $out = [];
    foreach ($schedule->events() as $event) {
        $command = $event->command ?? null;
        if ($command) {
            $command = preg_replace("/^.*?'artisan'\s*/", 'artisan ', (string) $command);
        }
        $out[] = [
            'command' => $command,
            'description' => $event->description,
            'expression' => $event->expression,
            'repeatSeconds' => property_exists($event, 'repeatSeconds') ? $event->repeatSeconds : null,
            'timezone' => is_string($event->timezone) ? $event->timezone : (string) ($event->timezone?->getName() ?? ''),
            'withoutOverlapping' => $event->withoutOverlapping,
            'expiresAt_minutes' => $event->expiresAt,
            'onOneServer' => $event->onOneServer,
            'runInBackground' => $event->runInBackground,
            'evenInMaintenanceMode' => $event->evenInMaintenanceMode,
        ];
    }

    return $out;
}

function viaChannels(ReflectionClass $r): ?string
{
    if (! $r->hasMethod('via')) {
        return null;
    }
    $src = methodSource($r->getMethod('via'));
    if (preg_match('/function via\s*\([^)]*\)[^{]*\{(.*)\}\s*$/s', $src, $mm)) {
        return trim(preg_replace('/\s+/', ' ', $mm[1]));
    }

    return null;
}

function dumpMail(): array
{
    $out = ['mailables' => [], 'notifications' => []];
    foreach (classesIn('app/Mail', 'App\\Mail') as $class) {
        $r = new ReflectionClass($class);
        $view = null;
        foreach (['content', 'build'] as $m) {
            if ($r->hasMethod($m) && $r->getMethod($m)->class === $class) {
                if (preg_match_all("/(markdown|view|html|text)\s*[:(]\s*['\"]([^'\"]+)['\"]/", methodSource($r->getMethod($m)), $mm, PREG_SET_ORDER)) {
                    $view = array_map(fn ($x) => $x[1].':'.$x[2], $mm);
                }
            }
        }
        $out['mailables'][] = [
            'class' => $class,
            'file' => fileLine($class),
            'queued' => $r->implementsInterface(Illuminate\Contracts\Queue\ShouldQueue::class),
            'views' => $view,
        ];
    }
    foreach (classesIn('app/Notifications', 'App\\Notifications') as $class) {
        $r = new ReflectionClass($class);
        if ($r->isAbstract() || $r->isInterface() || $r->isTrait()) {
            continue;
        }
        $to = [];
        foreach ($r->getMethods() as $m) {
            if (str_starts_with($m->getName(), 'to') && $m->getName() !== 'toString') {
                $to[] = $m->getName();
            }
        }
        $out['notifications'][] = [
            'class' => $class,
            'file' => fileLine($class),
            'queued' => $r->implementsInterface(Illuminate\Contracts\Queue\ShouldQueue::class),
            'via_source' => viaChannels($r),
            'renderers' => $to,
        ];
    }

    return $out;
}

function dumpMcpTools(): array
{
    $out = [];
    $registry = app(App\Mcp\ToolRegistry::class);
    $groupOf = [];
    foreach ((array) config('mcp.groups', []) as $group) {
        foreach ($group::tools() as $class) {
            $groupOf[$class] = $group;
        }
    }
    foreach ($registry->all() as $name => $tool) {
        $class = get_class($tool);
        $out[] = [
            'name' => $name,
            'class' => $class,
            'group' => $groupOf[$class] ?? null,
            'file' => fileLine($class),
            'title' => $tool->title(),
            'description' => $tool->description(),
            'scope' => $tool->scope(),
            'permission' => $tool->permission()?->value ?? null,
            'enabled' => $tool->enabled(),
            'destructive' => $tool->destructive(),
            'idempotent' => $tool->idempotent(),
            'openWorld' => $tool->openWorld(),
            'inputSchema' => $tool->inputSchema(),
        ];
    }

    return $out;
}

function dumpApi(): array
{
    $tools = app(App\Mcp\ToolRegistry::class)->all();
    $out = [];
    foreach (App\Api\ApiRoutes::all() as $route) {
        $tool = $tools[$route['tool']] ?? null;
        $out[] = $route + ['url' => '/api/v1/'.ltrim($route['path'], '/'), 'tool_class' => $tool ? get_class($tool) : null, 'scope' => $tool?->scope()];
    }

    return [
        'note' => 'REST routes under /api/v1 generated from MCP tools (app/Api/ApiRoutes.php); route:list shows them as Closure. Also: GET /api/v1/openapi.json, GET /api/v1/, GET /api/v1/tools, POST /api/v1/tools/{name}. Auth: Bearer sos_ key with audience=api (AuthenticateApiKey).',
        'count' => count($out),
        'routes' => $out,
    ];
}

function describeListener(mixed $l): string
{
    if (is_string($l)) {
        return $l;
    }
    if (is_array($l)) {
        return (is_object($l[0]) ? get_class($l[0]) : $l[0]).'@'.$l[1];
    }
    if ($l instanceof Closure) {
        $r = new ReflectionFunction($l);
        $static = $r->getClosureScopeClass()?->getName();

        return 'Closure '.rel((string) $r->getFileName()).':'.$r->getStartLine().($static ? " ($static)" : '');
    }

    return get_debug_type($l);
}

function dumpEvents(): array
{
    $raw = Event::getRawListeners();
    $listeners = [];
    foreach ($raw as $event => $ls) {
        $descs = array_map('describeListener', $ls);
        $interesting = str_starts_with((string) $event, 'App\\') || str_contains((string) $event, 'Fortify') || str_contains((string) $event, 'Auth\\Events')
            || array_filter($descs, fn ($d) => str_contains($d, 'App\\') || str_contains($d, 'app/') || str_contains($d, 'routes/') || str_contains($d, 'bootstrap/'));
        if (! $interesting) {
            continue;
        }
        $listeners[] = ['event' => $event, 'listeners' => $descs];
    }
    usort($listeners, fn ($a, $b) => strcmp($a['event'], $b['event']));
    $events = [];
    foreach (classesIn('app/Events', 'App\\Events') as $class) {
        $r = new ReflectionClass($class);
        $events[] = ['class' => $class, 'file' => fileLine($class), 'broadcasts' => $r->implementsInterface(Illuminate\Contracts\Broadcasting\ShouldBroadcast::class)];
    }
    $listenerClasses = [];
    foreach (classesIn('app/Listeners', 'App\\Listeners') as $class) {
        $r = new ReflectionClass($class);
        $handles = [];
        foreach ($r->getMethods() as $m) {
            if (str_starts_with($m->getName(), 'handle') && $m->getNumberOfParameters() > 0) {
                $t = $m->getParameters()[0]->getType();
                $handles[] = $m->getName().'('.($t ? (string) $t : '?').')';
            }
        }
        $listenerClasses[] = ['class' => $class, 'file' => fileLine($class), 'queued' => $r->implementsInterface(Illuminate\Contracts\Queue\ShouldQueue::class), 'handles' => $handles];
    }
    // Model observers / booted hooks are registered lazily; list eloquent.* listeners registered at boot.
    return ['event_classes' => $events, 'listener_classes' => $listenerClasses, 'registered_listeners' => $listeners];
}

function dumpMiddleware(): array
{
    $kernel = app(HttpKernel::class);
    $router = app('router');
    $classes = [];
    foreach (classesIn('app/Http/Middleware', 'App\\Http\\Middleware') as $class) {
        $classes[] = ['class' => $class, 'file' => fileLine($class)];
    }

    return [
        'global' => $kernel->getGlobalMiddleware(),
        'groups' => $router->getMiddlewareGroups(),
        'aliases' => $router->getMiddleware(),
        'priority' => $kernel->getMiddlewarePriority(),
        'app_middleware_classes' => $classes,
    ];
}

function dumpConfigEnv(): array
{
    global $root;
    $out = [];
    foreach (glob("$root/config/*.php") as $file) {
        $tokens = PhpToken::tokenize(file_get_contents($file));
        $n = count($tokens);
        // Track the array key path by watching 'key' => and brackets.
        $stack = [];
        $pendingKey = null;
        for ($i = 0; $i < $n; $i++) {
            $t = $tokens[$i];
            if ($t->is(T_CONSTANT_ENCAPSED_STRING)) {
                $j = $i + 1;
                while ($j < $n && $tokens[$j]->is(T_WHITESPACE)) {
                    $j++;
                }
                if ($j < $n && $tokens[$j]->is(T_DOUBLE_ARROW)) {
                    $pendingKey = trim($t->text, "'\"");
                }
            }
            if ($t->text === '[') {
                $stack[] = $pendingKey;
                $pendingKey = null;
            } elseif ($t->text === ']') {
                array_pop($stack);
            } elseif ($t->text === ',') {
                $pendingKey = null;
            }
            if ($t->is(T_STRING) && $t->text === 'env') {
                $j = $i + 1;
                while ($j < $n && $tokens[$j]->is(T_WHITESPACE)) {
                    $j++;
                }
                if ($j >= $n || $tokens[$j]->text !== '(') {
                    continue;
                }
                $depth = 0;
                $args = [''];
                for ($k = $j; $k < $n; $k++) {
                    $tx = $tokens[$k]->text;
                    if (in_array($tx, ['(', '[', '{'], true)) {
                        $depth++;
                        if ($depth === 1) {
                            continue;
                        }
                    } elseif (in_array($tx, [')', ']', '}'], true)) {
                        $depth--;
                        if ($depth === 0) {
                            break;
                        }
                    } elseif ($tx === ',' && $depth === 1) {
                        $args[] = '';

                        continue;
                    }
                    $args[count($args) - 1] .= $tx;
                }
                $keyPath = array_values(array_filter(array_merge($stack, [$pendingKey]), fn ($x) => $x !== null));
                $out[] = [
                    'env' => trim(trim($args[0]), "'\""),
                    'default' => isset($args[1]) ? trim(preg_replace('/\s+/', ' ', $args[1])) : null,
                    'config' => basename($file, '.php').($keyPath ? '.'.implode('.', $keyPath) : ''),
                    'file' => rel($file).':'.$t->line,
                ];
            }
        }
    }

    return $out;
}

$kind = $argv[1] ?? 'all';
$outFile = $argv[2] ?? null;
$map = [
    'models' => 'dumpModels', 'jobs' => 'dumpJobs', 'commands' => 'dumpCommands', 'schedule' => 'dumpSchedule',
    'mail' => 'dumpMail', 'mcp_tools' => 'dumpMcpTools', 'events' => 'dumpEvents', 'middleware' => 'dumpMiddleware',
    'config_env' => 'dumpConfigEnv', 'api_v1' => 'dumpApi',
];
if (! isset($map[$kind])) {
    fwrite(STDERR, 'unknown kind '.$kind.PHP_EOL);
    exit(1);
}
$json = json_encode($map[$kind](), JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PARTIAL_OUTPUT_ON_ERROR);
if ($outFile) {
    file_put_contents($outFile, $json.PHP_EOL);
} else {
    echo $json.PHP_EOL;
}
