<?php

/**
 * Dumps timezone_identifiers_list() per DateTimeZone group for the `timezone`
 * rule (Node's Intl list differs from PHP's): next/src/server/laravel/validation/timezones.json.
 *
 *   port/oracle/run.sh php port/scripts/fixtures/validation/timezones.php
 */

declare(strict_types=1);

$root = dirname(__DIR__, 4);
$groups = ['AFRICA', 'AMERICA', 'ANTARCTICA', 'ARCTIC', 'ASIA', 'ATLANTIC', 'AUSTRALIA', 'EUROPE', 'INDIAN', 'PACIFIC', 'UTC', 'ALL', 'ALL_WITH_BC'];
$out = [];
foreach ($groups as $group) {
    $out[$group] = timezone_identifiers_list(constant(DateTimeZone::class.'::'.$group));
}
// Abbreviations timelib understands in date strings ('est', 'cet', military 'a'..'z'): first entry's offset.
$out['ABBREVIATIONS'] = [];
foreach (DateTimeZone::listAbbreviations() as $abbr => $entries) {
    $out['ABBREVIATIONS'][$abbr] = $entries[0]['offset'];
}
file_put_contents($root.'/next/src/server/laravel/validation/timezones.json', json_encode($out, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR)."\n");
fwrite(STDERR, "wrote next/src/server/laravel/validation/timezones.json\n");
