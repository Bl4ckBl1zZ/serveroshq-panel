<?php
// Str fixtures: [method, args, result] computed by Laravel's Str.
//   port/oracle/run.sh php port/scripts/fixtures/str_cases.php > next/tests/fixtures/laravel/str.json
require __DIR__.'/../../../vendor/autoload.php';

use Illuminate\Support\Str;

$cases = [];
$add = function (string $method, array $args) use (&$cases) {
    $cases[] = ['method' => $method, 'args' => $args, 'result' => Str::$method(...$args)];
};

foreach (['Hello World', 'ServerOS', 'Laravel', 'Héllo Wörld', 'foo_bar baz', 'user@example.com', '  --Foo--Bar--  ', 'Straße', 'Ünïcödé Ñame', 'Żółć', 'Привет мир', '日本語', 'a & b', "it's here", 'my_app', 'Café ☕ bar', 'ServerOS Cloud', 'Œuvre d’art', '100% sure!', "tab\there", 'Ελληνικά', 'naïve façade', ''] as $s) {
    $add('slug', [$s]);
}
$add('slug', ['Hello World-Foo', '_']);
$add('slug', ['Hello World', '.']);
$add('slug', ['Héllo World', '-', null]);

foreach (['Héllo', 'Straße', 'Привет', '日本語', 'Œuvre', '€100', "a\tb", '“quoted”', 'Ærøskøbing', 'ﬁne', 'plain ascii'] as $s) {
    $add('ascii', [$s]);
}
foreach (['jöhn@exämple.com|127.0.0.1', 'plain@example.com|10.0.0.1', 'Привет', 'a—b', '“x”', 'Ærø', "nb\u{00a0}sp", 'Ελλάδα'] as $s) {
    $add('transliterate', [$s]);
}
foreach (['hello world', "o'neil is here", 'foo-bar baz', '123abc', 'HELLO wORLD', 'a.b c', 'ümlaut über', 'jefferson_costella', 'x-y_z'] as $s) {
    $add('title', [$s]);
}
foreach (['emailNotificationSent', 'email_notification_sent', 'email notification sent', 'EmailNotification', 'hello-world', 'machine_id', 'API key', 'apiKey', 'fooBARBaz', 'laravel php framework', 'Laravel-PHP framework', 'cloudflare_dns', 'ssh  keys'] as $s) {
    $add('headline', [$s]);
}
foreach (['fooBar', 'FooBar', 'foo bar', 'Foo Bar Baz', 'already_snake', 'HTMLParser', 'fooBAR', 'foo', 'fooBar2Baz', 'Machine ID'] as $s) {
    $add('snake', [$s]);
}
$add('snake', ['fooBarBaz', '-']);
foreach (['foo_bar', 'foo-bar baz', 'hello world', 'FooBar', 'ümlaut_test', 'machine_id', '__x__'] as $s) {
    $add('studly', [$s]);
    $add('camel', [$s]);
}
foreach (['fooBar', 'FooBarBaz', 'machine Id'] as $s) {
    $add('kebab', [$s]);
}
foreach (['line', 'machine', 'status', 'app', 'workspace', 'key', 'policy', 'box', 'child', 'person', 'database', 'address', 'process', 'alias', 'index', 'mouse', 'sheep', 'data', 'deploy', 'day', 'entry', 'bus', 'quiz', 'analysis', 'leaf', 'wife', 'Machine', 'MACHINE', 'series', 'news', 'monitor', 'backup', 'repository', 'domain', 'second', 'minute', 'hour', 'copy', 'match', 'certificate', 'vulnerability', 'container', 'image', 'volume', 'woman', 'tooth', 'cookie', 'hero', 'potato', 'cactus', 'virus', 'crisis'] as $s) {
    $add('plural', [$s]);
}
$add('plural', ['line', 1]);
$add('plural', ['line', 0]);
$add('plural', ['line', -1]);
$add('plural', ['line', 2]);
foreach (['lines', 'machines', 'statuses', 'policies', 'boxes', 'children', 'people', 'databases', 'addresses', 'processes', 'indices', 'analyses', 'Users', 'leaves', 'wives', 'buses', 'monitors', 'copies'] as $s) {
    $add('singular', [$s]);
}
$add('limit', ['Hello world this is long', 10]);
$add('limit', ['Hello world', 20]);
$add('limit', ['Hello world', 11]);
$add('limit', ['日本語のテキストです', 5]);
$add('limit', ['abc   def', 5]);
$add('limit', ['The quick brown fox', 9, '...', true]);
$add('limit', ['The quick brown fox', 10, '...', true]);
$add('limit', ['Hello 😀 world', 7]);
$add('limit', [' trailing ', 3]);
$add('limit', ['Привет мир как дела', 8, '…']);
$add('limit', ['A commit message that is quite long and goes past the limit of the summary line by a fair bit, really', 60]);
$add('words', ['The quick brown fox jumps', 3]);
$add('words', ['  lead space words', 2]);
$add('words', ['one two', 5]);
$add('words', ['Привет мир как дела', 2, ' >>>']);
$add('mask', ['taylor@example.com', '*', 3]);
$add('mask', ['taylor@example.com', '*', -15, 3]);
$add('mask', ['1234567890', '*', 0, -4]);
$add('mask', ['ü日本語x', '#', 1, 2]);
$add('mask', ['abc', '*', 5]);
$add('mask', ['abc', '*', -10]);
$add('squish', ['  laravel   php  framework ']);
$add('squish', ["a\u{3164}\u{3164}b"]);
$add('squish', ["x\t\n y"]);
$add('squish', ["\u{00a0}nb\u{2003}sp\u{FEFF}"]);
$add('after', ['This is my name', 'is']);
$add('after', ['This is my name', 'xx']);
$add('afterLast', ['App\\Http\\Controllers\\Controller', '\\']);
$add('afterLast', ['ünï/cödé/ñame', '/']);
$add('before', ['This is my name', 'my']);
$add('beforeLast', ['This is my name is', 'is']);
$add('beforeLast', ['ünï/cödé/ñame', '/']);
$add('between', ['This is my name', 'This', 'name']);
$add('between', ['[a] bc [d]', '[', ']']);
$add('is', ['foo*', 'foobar']);
$add('is', ['*.test', 'a.serveros.test']);
$add('is', ['a/b/*', 'a/b/c/d']);
$add('is', ['FOO*', 'foobar', true]);
$add('is', ['FOO*', 'foobar']);
$add('is', [['x', 'f*r'], 'foobar']);
$add('is', ['a.b', 'axb']);
$add('contains', ['This is my name', 'my']);
$add('contains', ['This is my name', ['xyz', 'name']]);
$add('contains', ['This is my name', 'MY', true]);
$add('contains', ['This is my name', '']);
$add('startsWith', ['jason', 'jas']);
$add('startsWith', ['jason', ['day', 'ja']]);
$add('startsWith', ['jason', '']);
$add('endsWith', ['jason', 'on']);
$add('endsWith', ['jason', ['no', 'sn']]);
$add('padLeft', ['James', 10, '-=']);
$add('padRight', ['James', 10, '-=']);
$add('padBoth', ['James', 10, '_']);
$add('padLeft', ['ü', 3, 'é']);
$add('padLeft', ['long', 2]);
$add('wordCount', ["Hello fri3nd, you're looking good today!"]);
$add('wordCount', ['-dash start']);
$add('wordCount', ['trail-']);
$add('wordCount', ['Привет мир']);
$add('start', ['/test/string', '/']);
$add('start', ['test/string', '/']);
$add('start', ['//test/string', '/']);
$add('finish', ['abbcbc', 'bc']);
$add('finish', ['abbcbcbc', 'bc']);
$add('finish', ['abc', '/']);
$add('replaceFirst', ['bar', 'qux', 'foobar foobar']);
$add('replaceLast', ['bar', 'qux', 'foobar foobar']);
$add('replaceFirst', ['', 'qux', 'foobar']);
$add('ucfirst', ['ümlaut']);
$add('ucfirst', ['hello world']);
$add('ucfirst', ['ǆemal']);
$add('lcfirst', ['Hello']);
$add('lcfirst', ['Ümlaut']);
$add('lower', ['HÉLLO ß ÀÉ']);
$add('upper', ['straße éà']);
$add('substr', ['Привет мир', 1, 3]);
$add('substr', ['Привет', -3]);
$add('substr', ['Привет', 1, -2]);
$add('substr', ['abc', 5]);
$add('length', ['Привет😀']);
$add('isUuid', ['a0a2a2d2-0b87-4a18-83f2-2529882be2de']);
$add('isUuid', ['a0a2a2d2-0b87-4a18-83f2-2529882be2de', 4]);
$add('isUuid', ['a0a2a2d2-0b87-4a18-83f2-2529882be2de', 7]);
$add('isUuid', ['0191a5f2-7b3c-7d1e-8f00-123456789abc', 7]);
$add('isUuid', ['not-a-uuid']);
$add('isUuid', ['A0A2A2D2-0B87-4A18-83F2-2529882BE2DE']);
$add('isUlid', ['01ARZ3NDEKTSV4RRFFQ69G5FAV']);
$add('isUlid', ['01arz3ndektsv4rrffq69g5fav']);
$add('isUlid', ['81ARZ3NDEKTSV4RRFFQ69G5FAV']);
$add('isUlid', ['01ARZ3NDEKTSV4RRFFQ69G5FA']);
$add('isUlid', ['01ARZ3NDEKTSV4RRFFQ69G5FAI']);
$add('trim', ["\u{FEFF} hi \u{200B}"]);
$add('trim', ['--hi--', '-']);
$add('chopStart', ['https://serveros.com', ['http://', 'https://']]);
$add('chopEnd', ['app.blade.php', '.php']);
$add('wrap', ['value', '"']);
$add('remove', ['l', 'hello world']);
$add('replace', [['a', 'b'], ['b', 'c'], 'ab']);
$add('pluralStudly', ['VerifiedHuman']);
$add('pluralStudly', ['UserFeedback']);
$add('ucsplit', ['laravelPHPFramework']);
$add('ucsplit', ['ÖffentlicheÜberraschungen']);

echo json_encode($cases, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT)."\n";
