<?php

/**
 * Every PCRE pattern the app validates with (literal `regex:` / `not_regex:`
 * rule strings in app/, and the app's regex class constants such as
 * DeployRequest::DOMAIN_PATTERN), run against probe strings with preg_match:
 * next/tests/fixtures/validation/regex.json  [{pattern, source, results: [{subject, match}]}]
 *
 *   port/oracle/run.sh php port/scripts/fixtures/validation/regex.php
 */

declare(strict_types=1);

require __DIR__.'/bootstrap.php';

$patterns = [];

// 1. Literal rule strings in single quotes.
$it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($root.'/app'));
foreach ($it as $file) {
    if ($file->getExtension() !== 'php') {
        continue;
    }
    $code = (string) file_get_contents($file->getPathname());
    preg_match_all("/'(?:not_)?regex:((?:[^'\\\\]|\\\\.)+)'/", $code, $m);
    foreach ($m[1] as $raw) {
        $pattern = str_replace(["\\\\", "\\'"], ["\\", "'"], $raw);
        $patterns[$pattern] ??= 'rule string in '.substr($file->getPathname(), strlen($root) + 1);
    }
}

// 2. Regex-looking string constants on app classes.
foreach ($it as $file) {
    if ($file->getExtension() !== 'php') {
        continue;
    }
    $class = 'App\\'.str_replace(['/', '.php'], ['\\', ''], substr($file->getPathname(), strlen($root.'/app/')));
    if (! class_exists($class) && ! interface_exists($class) && ! trait_exists($class) && ! enum_exists($class)) {
        continue;
    }
    foreach ((new ReflectionClass($class))->getReflectionConstants() as $constant) {
        $value = $constant->getValue();
        if (! is_string($value) || strlen($value) < 3 || ! preg_match('/^([^\w\s\\\\]).*\1[a-zA-Z]*$/s', $value)) {
            continue;
        }
        if (@preg_match($value, '') === false) {
            continue;
        }
        $patterns[$value] ??= $class.'::'.$constant->getName();
    }
}

$probes = [
    '', 'a', 'abc', 'ABC', 'Abc-Def', 'a_b', 'a b', '123', '000123', '123456', "123456\n", "abc\n", "abc\r\n", "\nabc", 'abc ', ' abc', "\tabc",
    'ä', 'é', 'Ünïcödé', '😀', "a\u{00A0}b", "a\u{2028}b", 'a..b', '../x', 'x/../y', '/x', '/proc/1', '/sys', '/devices', 'x/y', './x', '.x',
    'v1.2.3', '1.2.3-beta.1', '1.2', 'sha256:'.str_repeat('a', 64), str_repeat('f', 64), str_repeat('F', 64), str_repeat('a', 32), '#fff', '#a1b2c3',
    '10.0.0.0/8', '300.1.1.1/40', 'user@host', 'feature/x', 'main', 'refs/heads/main', 'ghcr.io/x/y:1', 'nginx', 'nginx:latest', 'library/nginx',
    'data:image/png;base64,AAA=', 'data:image/svg;base64,AAA=', 'C0123ABC', 'G12', 'c0123abc', '12:30', '24:00', '09:59', 'a.zip', 'A.ZIP',
    "\x00", "x\x01y", "x\x7fy", 'postgres://x', 'postgresql:x', ' postgres:x', 'x=y', 'example.com', 'sub.example.co.uk', 'localhost', 'xn--bcher-kva.example',
    '-abc', 'abc-', 'a-b-c', 'a--b', 'a.b', '_ab', 'ab_', 'a:b', 'a b c', 'a'.str_repeat('b', 80), str_repeat('x', 300), '\\\\server\\share', ' \\x',
    'anthropic:claude-3', 'openai:gpt', 'custom:x[1]', 'owner/repo', 'owner/repo/extra', 'tag:prod', 'tag:Prod', 'docker-compose.yml', 'compose.yaml',
    'my_volume', '/var/lib/data', 'C:\\x', 'abc123', 'ABC123', '0', '1', '-1', '12345678901234567890',
];

$out = [];
foreach ($patterns as $pattern => $source) {
    $results = [];
    foreach ($probes as $probe) {
        $results[] = ['subject' => $probe, 'match' => preg_match($pattern, $probe)];
    }
    $out[] = ['pattern' => $pattern, 'source' => $source, 'results' => $results];
}

write_json('next/tests/fixtures/validation/regex.json', $out);
fwrite(STDERR, count($out)." patterns\n");
