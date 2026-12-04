<?php

/**
 * What Laravel's translator returns for a sample of keys, replacements and
 * plural choices in every locale: next/tests/fixtures/validation/translator.json
 *   {"get": [{key, replace, locale, result}], "choice": [{key, count, replace, locale, result}]}
 *
 *   port/oracle/run.sh php port/scripts/fixtures/validation/translator.php
 */

declare(strict_types=1);

require __DIR__.'/bootstrap.php';

$locales = ['en', 'es', 'de', 'hi', 'zh-CN', 'fr'];
$json = json_decode((string) file_get_contents($root.'/lang/de.json'), true);
$keys = array_keys($json);

// A spread of JSON keys: every 25th key, every key with a placeholder among the first 2000, every plural key.
$sample = [];
foreach ($keys as $i => $key) {
    if ($i % 25 === 0 || (str_contains($key, ':') && $i < 2000 && $i % 3 === 0) || str_contains($key, '|')) {
        $sample[] = (string) $key;
    }
}
$groupKeys = [
    'validation.required', 'validation.between', 'validation.between.string', 'validation.min.numeric', 'validation.attributes',
    'validation.attributes.email', 'validation.custom', 'validation.custom.attribute-name.rule-name', 'validation.password.mixed',
    'validation.missing_key', 'auth.failed', 'auth.password', 'auth.throttle', 'passwords.reset', 'passwords.throttled',
    'pagination.next', 'pagination.previous', 'http-statuses.404', 'http-statuses', 'actions.create', 'actions.missing',
    'Machines', 'Not a real key', 'nope.nope', 'validation', '', 'Saved.', 'validation.enum', 'validation.values',
];

$replacements = [
    [],
    ['attribute' => 'email', 'seconds' => 30, 'name' => 'ada', 'count' => 3, 'min' => 2, 'max' => 9, 'repo' => 'serveros/panel'],
    ['attribute' => 'first name', 'value' => null, 'flag' => true, 'n' => 1.5],
];

$get = [];
foreach ($locales as $locale) {
    foreach (array_merge($groupKeys, $sample) as $i => $key) {
        $replace = $replacements[$i % count($replacements)];
        $get[] = ['key' => $key, 'replace' => $replace ?: new stdClass, 'locale' => $locale, 'result' => __($key, $replace, $locale)];
    }
    // Current-locale lookups (no explicit locale) and fallback.
    app()->setLocale($locale);
    foreach (['validation.required', 'Machines', 'Saved.', 'auth.failed'] as $key) {
        $get[] = ['key' => $key, 'replace' => ['attribute' => 'x'], 'locale' => null, 'current' => $locale, 'result' => __($key, ['attribute' => 'x'])];
    }
    app()->setLocale('en');
}

$choiceLines = [
    'apple|apples', '{0} none|[1,19] some|[20,*] many', '{0} There are none|{1} There is one|[2,*] There are :count', '[*,0] nothing|[1,*] something',
    'one', '{1} exactly one|other', ':count item|:count items', '{0}  padded |[1,*] x', '[0,1] low|[2,9] mid', 'a|b|c|d',
];
$choice = [];
foreach ($locales as $locale) {
    foreach (array_merge($choiceLines, array_values(array_filter($sample, fn ($k) => str_contains($k, '|')))) as $line) {
        foreach ([0, 1, 2, 5, 11, 21, 101, -1] as $count) {
            $choice[] = ['key' => $line, 'count' => $count, 'replace' => ['name' => 'Ada'], 'locale' => $locale, 'result' => trans_choice($line, $count, ['name' => 'Ada'], $locale)];
        }
    }
    $choice[] = ['key' => ':count apple|:count apples', 'count' => 3, 'replace' => ['count' => 'three'], 'locale' => $locale, 'result' => trans_choice(':count apple|:count apples', 3, ['count' => 'three'], $locale)];
}

$selector = new Illuminate\Translation\MessageSelector;
$plural = [];
foreach (['en', 'de', 'es', 'hi', 'zh-CN', 'zh_CN', 'fr', 'ru', 'pl', 'ar', 'cs', 'xx'] as $locale) {
    foreach ([0, 1, 2, 3, 4, 5, 11, 12, 21, 22, 25, 101, 111] as $n) {
        $plural[] = ['locale' => $locale, 'n' => $n, 'index' => $selector->getPluralIndex($locale, $n)];
    }
}

write_json('next/tests/fixtures/validation/translator.json', ['get' => $get, 'choice' => $choice, 'plural' => $plural]);
