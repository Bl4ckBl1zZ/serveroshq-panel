<?php

/**
 * Lists every Pest test declared in tests/Feature and tests/Unit with its
 * describe() path, line and chained modifiers (with/skip/todo/group/...),
 * using PHP's tokenizer. No app boot needed.
 *
 *   port/oracle/run.sh php port/scripts/tests.php > out.json
 */

declare(strict_types=1);

$root = dirname(__DIR__, 2);
$files = [];
foreach (['tests/Feature', 'tests/Unit'] as $dir) {
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator("$root/$dir", FilesystemIterator::SKIP_DOTS));
    foreach ($it as $f) {
        if (str_ends_with($f->getFilename(), 'Test.php')) {
            $files[] = substr($f->getPathname(), strlen($root) + 1);
        }
    }
}
sort($files);

function unquote(string $s): string
{
    $q = $s[0];
    $body = substr($s, 1, -1);

    return $q === "'" ? str_replace(["\\'", '\\\\'], ["'", '\\'], $body) : stripcslashes($body);
}

$out = [];
$total = 0;
foreach ($files as $file) {
    $tokens = array_values(array_filter(
        PhpToken::tokenize(file_get_contents("$root/$file")),
        fn (PhpToken $t) => ! $t->is([T_WHITESPACE, T_COMMENT, T_DOC_COMMENT]),
    ));
    $n = count($tokens);
    $depth = 0;              // combined ( [ { depth
    $describes = [];         // [name, depth at which it closes]
    $pendingTest = null;     // index into $tests while its call is open: [idx, closeDepth]
    $chainDepth = 0;
    $chainFor = null;        // idx of test whose ->modifier chain we're reading
    $tests = [];
    $describeChain = null;
    for ($i = 0; $i < $n; $i++) {
        $t = $tokens[$i];
        $prev = $tokens[$i - 1] ?? null;
        $next = $tokens[$i + 1] ?? null;
        $next2 = $tokens[$i + 2] ?? null;
        $atStatement = $prev === null || in_array($prev->text, [';', '{', '}'], true) || $prev->is(T_OPEN_TAG);
        if ($t->is(T_STRING) && in_array($t->text, ['it', 'test', 'describe'], true) && $atStatement
            && $next?->text === '(' && $next2?->is(T_CONSTANT_ENCAPSED_STRING)) {
            $name = unquote($next2->text);
            if ($t->text === 'describe') {
                $describes[] = [$name, $depth];   // closes when depth returns to this after its '('
            } else {
                $tests[] = [
                    'name' => $name,
                    'kind' => $t->text,
                    'describe' => array_map(fn ($d) => $d[0], $describes),
                    'line' => $t->line,
                    'modifiers' => [],
                ];
                $pendingTest = [count($tests) - 1, $depth];
            }
        }
        if (in_array($t->text, ['(', '[', '{'], true) || $t->is([T_CURLY_OPEN, T_DOLLAR_OPEN_CURLY_BRACES])) {
            $depth++;
        } elseif (in_array($t->text, [')', ']', '}'], true)) {
            $depth--;
            if ($pendingTest !== null && $depth === $pendingTest[1]) {
                $chainFor = $pendingTest[0];
                $chainDepth = $pendingTest[1];
                $pendingTest = null;
            }
            while ($describes && $depth === end($describes)[1] && $t->text === ')') {
                array_pop($describes);
            }
        }
        // ->modifier( right after a test call (or after a previous modifier) at the same depth
        if ($chainFor !== null && $pendingTest === null) {
            if ($t->is(T_OBJECT_OPERATOR) && $next?->is(T_STRING) && $depth === $chainDepth) {
                $tests[$chainFor]['modifiers'][] = $next->text;
            } elseif ($t->text === ';') {
                $chainFor = null;
            }
        }
    }
    foreach ($tests as &$test) {
        $test['modifiers'] = array_values(array_unique($test['modifiers']));
    }
    unset($test);
    $total += count($tests);
    $out[] = [
        'file' => $file,
        'suite' => str_starts_with($file, 'tests/Unit') ? 'Unit' : 'Feature',
        'count' => count($tests),
        'tests' => $tests,
    ];
}

echo json_encode(['files' => count($out), 'declared_tests' => $total, 'suites' => $out], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE).PHP_EOL;
