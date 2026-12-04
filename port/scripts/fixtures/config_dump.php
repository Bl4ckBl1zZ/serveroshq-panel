<?php
/*
 * Dumps config()->all() for the config files the Next.js port mirrors, without
 * reading the repo .env (only the env passed to the container counts).
 *
 *   ORACLE_ENV="-e APP_KEY=... -e APP_URL=..." port/oracle/run.sh php port/scripts/fixtures/config_dump.php [names...]
 *
 * With no names, prints the list of every top-level config key.
 *
 * The fixtures next/tests/fixtures/laravel/config.{default,custom}.json were made with
 * their own `env` block as a docker env file (values literal, one KEY=VALUE per line):
 *   jq -r '.env | to_entries[] | "\(.key)=\(.value)"' config.custom.json > /tmp/custom.env
 *   ORACLE_ENV="--env-file /tmp/custom.env" port/oracle/run.sh php port/scripts/fixtures/config_dump.php \
 *       api app auth broadcasting cache concurrency cors daemon database filesystems fortify fortify-options \
 *       passkeys hashing images inertia sentry logging mail mcp monitors pulse queue security serveros \
 *       services session view
 */
require __DIR__.'/../../../vendor/autoload.php';

$app = require __DIR__.'/../../../bootstrap/app.php';
$app->loadEnvironmentFrom('.env.port-fixture-none');
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$names = array_slice($argv, 1);
$all = config()->all();
if ($names === []) {
    echo json_encode(array_keys($all)), "\n";
    exit;
}
$out = [];
foreach ($names as $n) {
    $out[$n] = $all[$n] ?? null;
}
echo json_encode($out, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION | JSON_PARTIAL_OUTPUT_ON_ERROR), "\n";
