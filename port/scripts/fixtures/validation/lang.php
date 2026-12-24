<?php

/**
 * Converts the PHP translation groups the panel loads (framework
 * `Illuminate/Translation/lang/en/*.php` overlaid by the app's `lang/{locale}/*.php`,
 * exactly as Laravel's FileLoader merges them) into JSON files the Next.js
 * translator imports: next/src/server/lang/<locale>/<group>.json.
 *
 *   port/oracle/run.sh php port/scripts/fixtures/validation/lang.php
 */

declare(strict_types=1);

require __DIR__.'/bootstrap.php';

$loader = app('translator')->getLoader();
$locales = config('app.locales') ? array_keys(config('app.locales')) : ['en', 'es', 'de', 'hi', 'ko', 'zh-CN'];
$locales = array_values(array_unique(array_merge(['en'], array_map('strval', $locales))));

$groups = [];
foreach ($loader->paths() as $path) {
    foreach (glob($path.'/*/*.php') ?: [] as $file) {
        $groups[basename($file, '.php')] = true;
    }
}
$groups = array_keys($groups);
sort($groups);

$index = [];
foreach ($locales as $locale) {
    foreach ($groups as $group) {
        $lines = $loader->load($locale, $group, '*');
        if ($lines === []) {
            continue;
        }
        write_json("next/src/server/lang/$locale/$group.json", $lines);
        $index[$locale][] = $group;
    }
}

fwrite(STDERR, 'paths: '.json_encode($loader->paths())."\njsonPaths: ".json_encode($loader->jsonPaths())."\n");
write_json('next/src/server/lang/manifest.json', ['locales' => $locales, 'groups' => $index]);

// The TypeScript index the translator imports (static imports, so bundlers ship the files).
$ts = "/**\n * Laravel's PHP translation groups per locale (validation, passwords, sign-in), converted\n * to JSON once by port/scripts/fixtures/validation/lang.php. The JSON files next to this\n * are their source now: edit them, and add a new group's import here.\n */\n";
$names = [];
foreach ($index as $locale => $localeGroups) {
    foreach ($localeGroups as $group) {
        $name = preg_replace('/[^A-Za-z0-9]/', '_', $locale.'_'.$group);
        $names[$locale][$group] = $name;
        $ts .= "import $name from './$locale/$group.json';\n";
    }
}
$ts .= "\nexport type LangLines = { [key: string]: string | LangLines } | string[];\n\n";
$ts .= "export const groups: Record<string, Record<string, LangLines>> = {\n";
foreach ($names as $locale => $localeGroups) {
    $ts .= "    '$locale': {\n";
    foreach ($localeGroups as $group => $name) {
        $ts .= "        '$group': $name as LangLines,\n";
    }
    $ts .= "    },\n";
}
$ts .= "};\n";
file_put_contents($root.'/next/src/server/lang/index.ts', $ts);
fwrite(STDERR, "wrote next/src/server/lang/index.ts\n");
