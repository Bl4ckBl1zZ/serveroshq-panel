<?php
// Dumps the voku/portable-ascii tables Str::ascii/slug/transliterate use and PHP's
// htmlentities table (RateLimiter::cleanRateLimiterKey), for next/src/server/laravel/data/.
//   port/oracle/run.sh php port/scripts/fixtures/gen_str_data.php > /tmp/strdata.json
//   node port/scripts/fixtures/gen_str_data.mjs /tmp/strdata.json
require __DIR__.'/../../../vendor/autoload.php';

use voku\helper\ASCII;

$r = new ReflectionClass(ASCII::class);
$all = $r->getMethod('getAsciiAllReplacementMap');
$lang = $r->getMethod('getAsciiLanguageReplacementMap');
$map = array_merge([], $all->invoke(null, false, false), $lang->invoke(null, 'en', false, false));

$banks = [];
$dir = dirname($r->getFileName()).'/data';
foreach ($argv[1] ?? [] ? explode(',', $argv[1]) : ['000', '001', '002', '003', '004', '005', '01e', '020', '021', '022', '024', '025', '0fb', '0ff'] as $bank) {
    $file = "$dir/x$bank.php";
    if (is_file($file)) {
        $banks[$bank] = (object) (include $file);
    }
}

$maps = $r->getMethod('getData')->invoke(null, 'ascii_by_languages');
$bidi = $r->getProperty('BIDI_UNI_CODE_CONTROLS_TABLE');

echo json_encode([
    'en_in_maps' => isset($maps['en']),
    'msword' => $maps[ASCII::EXTRA_MSWORD_CHARS_LANGUAGE_CODE] ?? [],
    'whitespace' => array_keys($maps[ASCII::EXTRA_WHITESPACE_CHARS_LANGUAGE_CODE] ?? []),
    'bidi' => array_values($bidi->getValue()),
    'ascii_en' => $map,
    'unknown_markers' => array_keys($r->getConstant('UNKNOWN_TRANSLITERATION_MARKERS') ?: []),
    'translit_banks' => $banks,
    'htmlentities' => get_html_translation_table(HTML_ENTITIES, ENT_QUOTES | ENT_SUBSTITUTE | ENT_HTML401, 'UTF-8'),
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
