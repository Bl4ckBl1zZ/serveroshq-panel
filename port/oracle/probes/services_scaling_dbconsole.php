<?php
// DatabaseConsole's SQL, shell commands and daemon jobs, for next/tests/fixtures/services-scaling/database_console.json.
//   port/oracle/run.sh php port/oracle/probes/services_scaling_dbconsole.php > next/tests/fixtures/services-scaling/database_console.json
require __DIR__.'/../../../vendor/autoload.php';
$app = require __DIR__.'/../../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
use App\Support\Databases\DatabaseConsole;
$nonce = str_repeat('0123456789abcdef', 2);
$sql = [];
foreach (['postgres', 'mysql'] as $engine) {
    foreach (['databases', 'tables', 'query'] as $action) {
        $sql[] = [$engine, $action, DatabaseConsole::sql($engine, $action, "SELECT 'x'")];
    }
}
$commands = [];
foreach (['postgres', 'mysql'] as $engine) {
    foreach ([['databases', null, null, false], ['tables', 'shop', null, false], ['query', "o'brien db", "SELECT * FROM users WHERE name = 'o''brien'; -- $(rm -rf /)", false], ['query', '', 'DELETE FROM posts', true]] as [$action, $db, $q, $write]) {
        $commands[] = [$engine, $action, $db, $q, $write, DatabaseConsole::command($engine, $action, $db, $q, $write, $nonce)];
    }
}
$hostJobs = [];
foreach ([['postgres', 'query', 'shop', 'SELECT 1', false], ['mysql', 'tables', '', null, true]] as [$engine, $action, $db, $q, $write]) {
    $hostJobs[] = [$engine, 'systemd:x.service', $action, $db, $q, $write, DatabaseConsole::hostJob($engine, 'systemd:x.service', $action, $db, $q, $write, $nonce)];
}
echo json_encode(['nonce' => $nonce, 'sql' => $sql, 'commands' => $commands, 'hostJobs' => $hostJobs], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n";
