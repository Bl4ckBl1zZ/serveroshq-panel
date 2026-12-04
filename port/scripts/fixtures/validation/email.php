<?php

/**
 * Email rule fixtures: runs a battery of values through Laravel's
 * `validateEmail` (the `email` rule, egulias/email-validator v4 and
 * FILTER_VALIDATE_EMAIL) in each mode and writes
 * next/tests/fixtures/validation/email.json as [{value, mode, valid}].
 *
 *   port/oracle/run.sh php port/scripts/fixtures/validation/email.php
 *
 * Cases where PHP's FILTER_VALIDATE_EMAIL regex hits pcre.backtrack_limit
 * (many quoted segments in the local part) are left out and printed to stderr:
 * there the answer depends on the PCRE limit and JIT, not on the address.
 */

declare(strict_types=1);

require __DIR__.'/bootstrap.php';

use Illuminate\Support\Facades\Validator;

// The two patterns php-src (ext/filter/logical_filters.c) uses for FILTER_VALIDATE_EMAIL,
// copied from the PHP 8.4 binary; only used to detect PCRE limit errors.
const FILTER_EMAIL_REGEX = '/^(?!(?:(?:\x22?\x5C[\x00-\x7E]\x22?)|(?:\x22?[^\x5C\x22]\x22?)){255,})(?!(?:(?:\x22?\x5C[\x00-\x7E]\x22?)|(?:\x22?[^\x5C\x22]\x22?)){65,}@)(?:(?:[\x21\x23-\x27\x2A\x2B\x2D\x2F-\x39\x3D\x3F\x5E-\x7E]+)|(?:\x22(?:[\x01-\x08\x0B\x0C\x0E-\x1F\x21\x23-\x5B\x5D-\x7F]|(?:\x5C[\x00-\x7F]))*\x22))(?:\.(?:(?:[\x21\x23-\x27\x2A\x2B\x2D\x2F-\x39\x3D\x3F\x5E-\x7E]+)|(?:\x22(?:[\x01-\x08\x0B\x0C\x0E-\x1F\x21\x23-\x5B\x5D-\x7F]|(?:\x5C[\x00-\x7F]))*\x22)))*@(?:(?:(?!.*[^.]{64,})(?:(?:(?:xn--)?[a-z0-9]+(?:-+[a-z0-9]+)*\.){1,126}){1,}(?:(?:[a-z][a-z0-9]*)|(?:(?:xn--)[a-z0-9]+))(?:-+[a-z0-9]+)*)|(?:\[(?:(?:IPv6:(?:(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){7})|(?:(?!(?:.*[a-f0-9][:\]]){7,})(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){0,5})?::(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){0,5})?)))|(?:(?:IPv6:(?:(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){5}:)|(?:(?!(?:.*[a-f0-9]:){5,})(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){0,3})?::(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){0,3}:)?)))?(?:(?:25[0-5])|(?:2[0-4][0-9])|(?:1[0-9]{2})|(?:[1-9]?[0-9]))(?:\.(?:(?:25[0-5])|(?:2[0-4][0-9])|(?:1[0-9]{2})|(?:[1-9]?[0-9]))){3}))\]))$/iD';
const FILTER_EMAIL_REGEX_UNICODE = '/^(?!(?:(?:\x22?\x5C[\x00-\x7E]\x22?)|(?:\x22?[^\x5C\x22]\x22?)){255,})(?!(?:(?:\x22?\x5C[\x00-\x7E]\x22?)|(?:\x22?[^\x5C\x22]\x22?)){65,}@)(?:(?:[\x21\x23-\x27\x2A\x2B\x2D\x2F-\x39\x3D\x3F\x5E-\x7E\pL\pN]+)|(?:\x22(?:[\x01-\x08\x0B\x0C\x0E-\x1F\x21\x23-\x5B\x5D-\x7F\pL\pN]|(?:\x5C[\x00-\x7F]))*\x22))(?:\.(?:(?:[\x21\x23-\x27\x2A\x2B\x2D\x2F-\x39\x3D\x3F\x5E-\x7E\pL\pN]+)|(?:\x22(?:[\x01-\x08\x0B\x0C\x0E-\x1F\x21\x23-\x5B\x5D-\x7F\pL\pN]|(?:\x5C[\x00-\x7F]))*\x22)))*@(?:(?:(?!.*[^.]{64,})(?:(?:(?:xn--)?[a-z0-9]+(?:-+[a-z0-9]+)*\.){1,126}){1,}(?:(?:[a-z][a-z0-9]*)|(?:(?:xn--)[a-z0-9]+))(?:-+[a-z0-9]+)*)|(?:\[(?:(?:IPv6:(?:(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){7})|(?:(?!(?:.*[a-f0-9][:\]]){7,})(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){0,5})?::(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){0,5})?)))|(?:(?:IPv6:(?:(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){5}:)|(?:(?!(?:.*[a-f0-9]:){5,})(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){0,3})?::(?:[a-f0-9]{1,4}(?::[a-f0-9]{1,4}){0,3}:)?)))?(?:(?:25[0-5])|(?:2[0-4][0-9])|(?:1[0-9]{2})|(?:[1-9]?[0-9]))(?:\.(?:(?:25[0-5])|(?:2[0-4][0-9])|(?:1[0-9]{2})|(?:[1-9]?[0-9]))){3}))\]))$/iDu';

$values = [
    // Plain addresses.
    'user@example.com', 'USER@EXAMPLE.COM', 'first.last@example.com', 'first+tag@example.com',
    'user+tag+more@example.com', 'user_name@example.com', 'user-name@example.com', 'u@e.co', 'a@b.c',
    '1234@example.com', 'user@sub.example.co.uk', 'user@example-domain.com', 'user@123.com',
    'user@example.123', 'user@localhost', 'user@example', "o'reilly@example.com",
    'user%example.com@example.org', 'user!def@example.com', "#!$%&'*+-/=?^_`{}|~@example.org",
    'user=x@example.com', 'x@x.x.x.x', 'user@xn--bcher-kva.ch', 'user@a-b.c-d.e', 'user@ex--ample.com',
    'user@sub_domain.example.com', 'user@_example.com', 'us_er@example_.com', 'user@example.museum',
    'user@example.c', 'user@example.c0m', 'user@example.0com', 'user@example.co-m', 'user@1.2.3.4',
    'xn--user@example.com', 'user@xn--.com', 'user@xn--a.com', 'user@xn--fsq.jp', 'user@a.b.c.d.e.f.g.h',
    '_@example.com', '-@example.com', '+@example.com', '=@example.com', '~@example.com', '{}@example.com',
    'user@EXAMPLE.Com', 'user@e.x', 'user@ex.a-m.ple', 'user@1a.com', 'user@a1.b2',

    // Dots and hyphens.
    'user.@example.com', '.user@example.com', 'us..er@example.com', 'user@.example.com',
    'user@example..com', 'user@example.com.', 'user@-example.com', 'user@example-.com', 'user@example.com-',
    'user@example.-com', 'user@ex-.ample.com', 'user@a.b-.c', 'user@a.-b.c', 'user@a--b.c', 'user@-.com',
    'user@a-.com', 'a-@example.com', '-a@example.com', 'a.-b@example.com', 'a-.b@example.com',
    'user@example.-co', 'user@sub-.example.com', 'user@.', 'user@..', '.@example.com', 'a..@example.com',
    'user@example.com..', 'user@-', 'user@a-', 'user@a.b-', 'user@a.-',

    // Missing or extra @.
    'userexample.com', '', '@', '@@', '@example.com', 'user@', 'user@@example.com', 'us@er@example.com',
    'user@exa@mple.com', 'user@example.com@', 'a@b@c', 'user', 'user.example.com',

    // Whitespace.
    ' user@example.com', 'user@example.com ', 'us er@example.com', 'user @example.com', 'user@ example.com',
    'user@exa mple.com', "user\t@example.com", "user@\texample.com", 'user@example.com  ', ' ',
    "us\ter@example.com", 'user  @example.com', 'user@  example.com', ' @example.com', 'user@ ',

    // Quoted local parts.
    '"user"@example.com', '"us er"@example.com', '"user@x"@example.com', '"us\\"er"@example.com',
    '"us\\\\er"@example.com', '""@example.com', '"user".name@example.com', 'name."user"@example.com',
    'na"me"@example.com', '"user"name@example.com', '"user@example.com', 'user"@example.com',
    '"a"."b"@example.com', '"a b"."c d"@example.com', '"\\a"@example.com', '"a\\ b"@example.com',
    '" "@example.com', '"(comment)"@example.com', "\"tab\there\"@example.com", '"a"b"@example.com',
    'a\\@b@example.com', 'a\\"b@example.com', '\\a@example.com', 'a\\ b@example.com', '"a\\"@example.com',
    '"a"@b"@example.com', '"john..doe"@example.com', '".john"@example.com', '"john."@example.com',
    '"a,b"@example.com', '"a;b"@example.com', '"a[b]"@example.com', '"a<b>"@example.com', '"a:b"@example.com',
    '"üser"@example.com', '"a"@[127.0.0.1]', '"a" @example.com', ' "a"@example.com', '"a"(c)@example.com',
    '"@"@example.com', '"\\""@example.com', '"a\\\\"@example.com', '"a"."b"."c"@example.com',

    // Comments.
    '(comment)user@example.com', 'user(comment)@example.com', 'user@(comment)example.com',
    'user@example.com(comment)', 'user@example(comment).com', 'us(comment)er@example.com',
    '(unclosed@example.com', 'user)@example.com', '((nested))user@example.com', 'user@(c)example.com',
    'user(a(b)c)@example.com', 'user@example.(c)com', 'user@example.com(c', 'user@example.com)',
    'user()@example.com', '()user@example.com', 'user@()example.com', 'user(c) @example.com',
    'user@example(c)', 'user@(c).example.com', 'user(\\))@example.com', 'user(a\\ b)@example.com',

    // Domain literals.
    'user@[127.0.0.1]', 'user@[255.255.255.255]', 'user@[256.0.0.1]', 'user@[1.2.3]', 'user@[IPv6:2001:db8::1]',
    'user@[IPv6:2001:0db8:85a3:0000:0000:8a2e:0370:7334]', 'user@[IPv6:::1]', 'user@[IPv6:1::]',
    'user@[IPv6:1:2:3:4:5:6:7]', 'user@[IPv6:1:2:3:4:5:6:7:8]', 'user@[IPv6:1:2:3:4:5:6:7:8:9]',
    'user@[IPv6:1::2::3]', 'user@[IPv6:2001:db8::192.168.0.1]', 'user@[IPv6:1:2:3:4:5:6:1.2.3.4]',
    'user@[IPv6:gggg::1]', 'user@[ipv6:2001:db8::1]', 'user@[127.0.0.1', 'user@127.0.0.1]',
    'user@[127.0.0.1]x', 'user@sub.[127.0.0.1]', 'user@[1.2.3.4.5]', 'user@[ 1.2.3.4]', 'user@[1.2.3.4 ]',
    'user@[a b]', 'user@[example]', 'user@[]', 'user@[[1.2.3.4]]', 'user@[1.2.3.4\\]', 'user@[1.2\\.3.4]',
    'user@[IPv6:2001:db8:1ff::a0b:dbd0]', 'user@[IPv6::2001:db8::1]', 'user@[IPv6:2001:db8::1:]',
    'user@[IPv6:a:b:c:d:e::1.2.3.4]', 'user@[IPv6:1:2:3:4:5::1.2.3.4]', 'user@[IPv6:1:2:3:4::1.2.3.4]',
    'user@127.0.0.1', 'user@[001.002.003.004]', 'user@[IPv4:1.2.3.4]', 'user@[IPv6:fe80::1%eth0]',
    'user@[IPv6:1:2:3:4:5:6:7::]', 'user@[IPv6:::]', 'user@[IPv6:1:2:3:4:5:6:7:8::]', 'user@[0.0.0.0]',
    'user@[IPv6:12345::1]', 'user@[IPv6:2001:DB8::1]', 'user@[1.2.3.4]]', 'user@[1.2.3.4][5]',
    'user@[(c)1.2.3.4]', 'user@[1.2.3.4](c)', 'user@[IPv6 :1::2]', 'user@[IPv6:1:2:3:4:5:6:1.2.3.400]',

    // Unicode.
    'üser@example.com', 'user@exämple.com', 'user@bücher.ch', '用户@例子.广告', 'почта@пример.рф',
    'δοκιμή@παράδειγμα.δοκιμή', 'user@ſ.com', 'ſ@example.com', "user@\u{212A}.com", "\u{212A}@example.com",
    'test@ünïcödé.com', 'josé@example.com', 'user@xn--exmple-cua.com', 'user@例え.テスト', 'user@straße.de',
    '¿user@example.com', '¡user@example.com', 'user@exa¿mple.com', 'user@exa¡mple.com',
    "us\u{00A0}er@example.com", "user@exa\u{00A0}mple.com", "\u{200B}user@example.com",
    "user\u{200D}@example.com", "us\u{00AD}er@example.com", "user@ex\u{00AD}ample.com", 'user😀@example.com',
    '😀@example.com', 'user@😀.com', 'user@exa😀mple.com', 'user@example.com😀', '©user@example.com',
    'user€@example.com', "e\u{0301}@example.com", "user@e\u{0301}xample.com", 'user@例子。广告',
    'user@ｅｘａｍｐｌｅ.com', 'ｕｓｅｒ@example.com', 'user@αβγ.gr', "user@\u{0663}\u{0664}.com",
    'Pelé@example.com', 'user@münchen.de', 'user@例.jp', "user@exa\u{2028}mple.com", "us\u{2028}er@example.com",
    "user@\u{FEFF}example.com", "user@example.com\u{3000}", "us\u{3000}er@example.com", 'ä@ä.ä',
    "user@exa\u{FE0F}mple.com", "user@\u{E000}.com", "user@\u{10FFFF}.com", 'user@ex·ample.com',
    'user@ex‐ample.com', 'user@ex–ample.com', 'user@İstanbul.tr', 'user@ıx.tr', "a\u{0130}@example.com",
    'Ⓐ@example.com', 'user@Ⓐ.com', 'user@٣.com', 'user@exampleſ.com', 'user@xn--ſ.com',

    // Control characters and line breaks.
    "user\0@example.com", "user@exa\0mple.com", "\x01user@example.com", "user\x7f@example.com",
    "user@example\x7f.com", "user\x0b@example.com", "user\x0c@example.com", "\"us\x01er\"@example.com",
    "\"us\x7fer\"@example.com", "\"us\0er\"@example.com", "user\r@example.com", "user\n@example.com",
    "user\r\n@example.com", "user\r\n @example.com", "\r\n user@example.com", "user@example.com\n",
    "user@[1.2.\x013.4]", "user@[1.2.\x7f3.4]", "user@[1.2.\x003.4]", "\"a\\\x01\"@example.com",
    "(\x01)user@example.com", "user@exa\x1fmple.com", "\x1b@example.com",

    // Special characters.
    'user,name@example.com', 'user;name@example.com', 'user:name@example.com', 'user<name>@example.com',
    'user[name]@example.com', 'user@exa,mple.com', 'user@exa;mple.com', 'user@exa:mple.com',
    'user@exa/mple.com', 'user@exa\\mple.com', 'user/name@example.com', 'user@exa+mple.com', 'user@exa_mple.com',
    'user@exa!mple.com', 'user@exa#mple.com', 'user@exa$mple.com', 'user@exa%mple.com', 'user@exa&mple.com',
    "user@exa'mple.com", 'user@exa*mple.com', 'user@exa=mple.com', 'user@exa?mple.com', 'user@exa^mple.com',
    'user@exa`mple.com', 'user@exa{mple.com', 'user@exa|mple.com', 'user@exa}mple.com', 'user@exa~mple.com',
    'user@exa"mple.com', 'user@exa(mple.com', 'user@exa)mple.com', 'user@exa<mple.com', 'user@exa>mple.com',
    'user@exa[mple.com', 'user@exa]mple.com', 'user@IPv6.com', 'IPv6@example.com', 'user@example.IPv6',
    'user@abc4.com', 'user@4abc.com', 'user@a::b.com', 'us::er@example.com', 'user@exam::ple.com',
    'user@example.com/', 'user@example.com\\', 'user@exa\\-mple.com', 'mailto:user@example.com',
    '<user@example.com>', 'User <user@example.com>', 'user@example.com,other@example.com', 'user?@example.com',
    'user#@example.com', 'user&@example.com', 'user*@example.com', 'user`@example.com', 'user|@example.com',
    'user^@example.com', 'user$@example.com', 'user{@example.com', 'user}@example.com', 'user~@example.com',
    "user'@example.com", 'user/@example.com', 'user\\@example.com', 'user@exa\\@mple.com',
];

// Lengths: local part, labels, domain and the whole address.
foreach ([63, 64, 65, 66] as $n) {
    $values[] = str_repeat('a', $n).'@example.com';
    $values[] = '"'.str_repeat('a', $n - 2).'"@example.com';
    $values[] = '"'.str_repeat('a', $n).'"@example.com';
}
$values[] = str_repeat('a', 32).'.'.str_repeat('b', 32).'@example.com';
$values[] = str_repeat('ü', 32).'@example.com';
$values[] = str_repeat('ü', 33).'@example.com';
foreach ([61, 62, 63, 64, 65] as $n) {
    $values[] = 'user@'.str_repeat('a', $n).'.com';
    $values[] = 'user@example.'.str_repeat('b', $n);
    $values[] = 'user@x.'.str_repeat('b', $n).'.com';
    $values[] = 'user@'.str_repeat('a', $n - 1).'-b.com';
}
// Whole address at 253..256 bytes; domain at 252/253/254 bytes.
foreach ([253, 254, 255, 256] as $total) {
    $domain = str_repeat(str_repeat('d', 49).'.', 4).'com';  // 203 bytes
    $local = str_repeat('l', $total - 1 - strlen($domain));
    $values[] = $local.'@'.$domain;
}
foreach ([251, 252, 253] as $dlen) {
    $labels = [];
    $left = $dlen;
    while ($left > 0) {
        $take = min(50, $left);
        if ($left - $take === 1) {
            $take--;
        }
        $labels[] = str_repeat('e', $take);
        $left -= $take + 1;
    }
    $values[] = 'u@'.substr(implode('.', $labels), 0, $dlen);
}
// 254 characters but more bytes.
$values[] = str_repeat('é', 60).'@'.str_repeat('x', 60).'.'.str_repeat('y', 60).'.'.str_repeat('z', 60).'.com';
$values[] = str_repeat('é', 30).'@'.str_repeat('x', 60).'.'.str_repeat('y', 60).'.'.str_repeat('z', 60).'.com';
$values[] = 'user@'.str_repeat('é', 20).'.com';
// Non-ASCII labels around 63 bytes of punycode.
foreach ([52, 54, 55, 56, 57, 58, 59, 60, 61, 62] as $n) {
    $values[] = 'user@'.str_repeat('a', $n).'ü.com';
    $values[] = 'user@x.'.str_repeat('a', $n).'ü.com';
}
foreach ([14, 15, 16, 17, 18, 19, 20, 21] as $n) {
    $values[] = 'user@'.str_repeat('日', $n).'.jp';
    $values[] = 'user@x.'.str_repeat('日', $n).'.jp';
}
foreach ([30, 31, 32] as $n) {
    $values[] = 'user@'.str_repeat('ß', $n).'.de';
    $values[] = 'user@'.str_repeat('A', 30).str_repeat('Ä', $n - 25).'.de';
}
foreach ([20, 25, 28, 30] as $n) {
    $values[] = 'user@'.str_repeat('ä', $n).'.de';
}

// Many quoted segments (FILTER_VALIDATE_EMAIL backtracking) and long quoted strings.
foreach ([1, 2, 3, 4, 5, 6, 7, 8, 10, 20] as $n) {
    $values[] = implode('.', array_fill(0, $n, '"a"')).'@example.com';
    $values[] = implode('.', array_fill(0, $n, '"abc"')).'@x.io';
}
$values[] = '"'.str_repeat('\\a', 32).'"@example.com';
$values[] = '"'.str_repeat('\\a', 33).'"@example.com';
$values[] = str_repeat('a', 60).'"b"@example.com';
$values[] = 'a@'.str_repeat('a.', 120).'a-';
$values[] = 'a@'.str_repeat('xn--a.', 40).'-';
$values[] = 'a@'.str_repeat('a-', 100).'.com';
$values[] = 'user@'.str_repeat('a.', 100).'com';
$values[] = 'a@['.str_repeat('a:', 60).']';
$values[] = 'a@[IPv6:'.str_repeat('a:', 60).'1]';

// Non-strings.
$nonStrings = [123, null, true, false, ['a@b.c'], 1.5];

$modes = ['', 'rfc', 'strict', 'filter', 'filter_unicode', 'rfc,strict'];
$extraModes = ['rfc,filter', 'strict,filter_unicode', 'foo', 'rfc,rfc', 'filter,filter_unicode'];
$extraValues = ['user@example.com', 'üser@example.com', 'user@localhost', '"a b"@example.com', 'user@[127.0.0.1]', 'a@b'];

$validator = Validator::make([], []);
$cases = [];
$seen = [];
$skipped = 0;

$run = function (mixed $value, string $mode) use ($validator, &$cases, &$skipped): void {
    $params = $mode === '' ? [] : explode(',', $mode);
    if (is_string($value) && strlen($value) <= 254 && ! preg_match('/[\r\n]/', $value)) {
        foreach (['filter' => FILTER_EMAIL_REGEX, 'filter_unicode' => FILTER_EMAIL_REGEX_UNICODE] as $param => $regex) {
            if (in_array($param, $params, true)) {
                preg_match($regex, $value);
                if (preg_last_error() !== PREG_NO_ERROR) {
                    fwrite(STDERR, 'skip (PCRE '.preg_last_error_msg().') '.json_encode($value, JSON_UNESCAPED_UNICODE)." mode=$mode\n");
                    $skipped++;

                    return;
                }
            }
        }
    }
    $cases[] = ['value' => $value, 'mode' => $mode, 'valid' => $validator->validateEmail('e', $value, $params)];
};

foreach ($values as $value) {
    if (isset($seen[$value])) {
        continue;
    }
    $seen[$value] = true;
    foreach ($modes as $mode) {
        $run($value, $mode);
    }
}
foreach ($extraValues as $value) {
    foreach ($extraModes as $mode) {
        $run($value, $mode);
    }
}
foreach ($nonStrings as $value) {
    foreach (['', 'strict', 'filter'] as $mode) {
        $run($value, $mode);
    }
}

fwrite(STDERR, count($seen).' values, '.count($cases)." cases, $skipped skipped\n");
write_json('next/tests/fixtures/validation/email.json', $cases);
