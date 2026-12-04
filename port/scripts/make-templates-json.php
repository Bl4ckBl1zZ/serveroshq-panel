<?php
/*
 * Wrote src/server/support/ServiceTemplates/templates.json from the Laravel app's
 * resources/service-templates/*.php arrays, by slug, in glob order. templates.json is
 * now the source of the catalog; this only redoes the conversion from the last Laravel
 * commit (in the oracle, /app is that tree and /app/next this repo):
 *   port/oracle/run.sh php port/scripts/make-templates-json.php
 */
$root = dirname(__DIR__, 2);
$out = [];
foreach (glob($root.'/resources/service-templates/*.php') ?: [] as $path) {
    $out[basename($path, '.php')] = require $path;
}
file_put_contents($root.'/next/src/server/support/ServiceTemplates/templates.json', json_encode($out, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR)."\n");
echo count($out)." templates\n";
