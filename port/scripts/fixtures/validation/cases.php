<?php

/**
 * The validation case matrix for validator.php. Each case: id, data, rules
 * (strings and JSON rule specs), optional messages, attributes, locales.
 */

$missing = '__MISSING__';

// --- 1. single rule x many values (en) ---------------------------------------
$values = [
    'missing' => $missing,
    'null' => null,
    'empty' => '',
    'space' => '  ',
    'abc' => 'abc',
    'ABC' => 'ABC',
    'abc123' => 'abc123',
    's123' => '123',
    'i123' => 123,
    'f12_5' => 12.5,
    's12_5' => '12.5',
    'neg' => -5,
    's0' => '0',
    'i0' => 0,
    'true' => true,
    'false' => false,
    'strue' => 'true',
    'yes' => 'yes',
    'no' => 'no',
    'arr0' => [],
    'list3' => [1, 2, 3],
    'assoc' => ['a' => 1, 'b' => 2],
    'date' => '2024-01-15',
    'baddate' => '2024-02-30',
    'datetime' => '2024-01-15 10:30:00',
    'iso' => '2024-01-15T10:30:00+02:00',
    'notdate' => 'not a date',
    'email' => 'user@example.com',
    'url' => 'https://example.com/path?x=1#top',
    'httpurl' => 'http://localhost:8080',
    'ip4' => '127.0.0.1',
    'ip6' => '::1',
    'mac' => '00:1A:2B:3C:4D:5E',
    'json' => '{"a":1}',
    'tz' => 'Europe/Berlin',
    'hex' => '#fff',
    'uuid' => '550e8400-e29b-41d4-a716-446655440000',
    'ulid' => '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    'newline' => "abc\n",
    'unicode' => 'Ünïcödé',
    'dash' => 'a-b_c',
    'long' => str_repeat('x', 300),
    'big' => '123456789012345678901234567890',
    'exp' => '1e3',
    'spaced' => ' 42 ',
];

$singleRules = [
    'required', 'filled', 'present', 'missing', 'prohibited', 'accepted', 'declined', 'string', 'integer', 'integer:strict',
    'numeric', 'numeric:strict', 'boolean', 'boolean:strict', 'array', 'list', 'min:3', 'max:3', 'size:3', 'between:2,4',
    'integer|min:3', 'numeric|max:10', 'numeric|size:12.5', 'array|min:2', 'array|max:2', 'string|between:2,4', 'in:abc,123,0', 'not_in:abc,0',
    'regex:/^[a-z]+$/i', 'not_regex:/\d/', 'regex:/^\d{3}$/', 'email', 'url', 'url:https', 'uuid', 'ulid', 'ip', 'ipv4', 'ipv6', 'json', 'date',
    'date_format:Y-m-d', 'date_format:Y-m-d H:i:s', 'after:2024-01-01', 'before:tomorrow', 'after_or_equal:today', 'before_or_equal:2024-01-15',
    'after:now', 'date_equals:2024-01-15', 'alpha', 'alpha:ascii', 'alpha_num', 'alpha_dash', 'lowercase', 'uppercase', 'starts_with:ab,12', 'ends_with:c,3',
    'doesnt_start_with:a', 'doesnt_end_with:c', 'digits:3', 'digits_between:2,4', 'decimal:1', 'decimal:0,2', 'gt:10', 'gte:12.5', 'lt:0', 'lte:3',
    'multiple_of:5', 'timezone', 'timezone:all', 'hex_color', 'mac_address', 'ascii', 'contains:1', 'max_digits:2', 'min_digits:3',
    'sometimes|required', 'nullable|integer', 'bail|integer|min:5', 'integer|min:5', 'nullable|string|max:2', 'string|nullable|min:5',
    'required|email|max:10', 'file', 'image', 'mimes:png', 'json|max:5', 'array:a,b', 'base64', 'uuid:4', 'exclude', 'confirmed',
];

$cases = [];
foreach ($singleRules as $rule) {
    foreach ($values as $vname => $value) {
        $data = $value === $missing ? ['other' => 'x'] : ['field' => $value];
        $cases[] = ['id' => "single:$rule:$vname", 'data' => $data, 'rules' => ['field' => $rule], 'locales' => ['en']];
    }
}

// Same matrix in German for a subset of values (messages differ, logic does not).
foreach ($singleRules as $rule) {
    foreach (['missing', 'empty', 'abc', 'i123', 'list3', 'date', 'unicode'] as $vname) {
        $value = $values[$vname];
        $data = $value === $missing ? ['other' => 'x'] : ['field' => $value];
        $cases[] = ['id' => "single-de:$rule:$vname", 'data' => $data, 'rules' => ['field' => $rule], 'locales' => ['de']];
    }
}

// --- 2. dependent and presence rules --------------------------------------------
$deps = [
    ['required_if:type,tcp', ['type' => 'tcp']],
    ['required_if:type,tcp', ['type' => 'udp']],
    ['required_if:type,tcp', []],
    ['required_if:enabled,true', ['enabled' => true]],
    ['required_if:enabled,true', ['enabled' => 'true']],
    ['required_if:enabled,true', ['enabled' => '1']],
    ['required_if:enabled,1', ['enabled' => true]],
    ['required_if:mode,null', ['mode' => null]],
    ['required_if:count,5', ['count' => 5]],
    ['required_if:count,5', ['count' => '05']],
    ['required_unless:hosted,true', ['hosted' => false]],
    ['required_unless:hosted,true', ['hosted' => true]],
    ['required_unless:role,admin,owner', ['role' => 'member']],
    ['required_with:address', ['address' => 'x']],
    ['required_with:address', ['address' => '']],
    ['required_with:a,b', ['b' => 'x']],
    ['required_with_all:a,b', ['a' => 'x', 'b' => 'y']],
    ['required_with_all:a,b', ['a' => 'x']],
    ['required_without:site', []],
    ['required_without:site', ['site' => 'x']],
    ['required_without:a,b', ['a' => 'x']],
    ['required_without_all:template,changes,palette', []],
    ['required_without_all:template,changes,palette', ['palette' => ['x']]],
    ['prohibited_if:kind,a', ['kind' => 'a']],
    ['prohibited_unless:kind,a', ['kind' => 'b']],
    ['prohibited_if_accepted:remove_logo', ['remove_logo' => 'yes']],
    ['prohibited_if_accepted:remove_logo', ['remove_logo' => 'no']],
    ['prohibited_if_declined:keep', ['keep' => false]],
    ['prohibits:url,machine', ['url' => 'x']],
    ['prohibits:url,machine', []],
    ['accepted_if:plan,pro', ['plan' => 'pro']],
    ['declined_if:plan,pro', ['plan' => 'pro']],
    ['required_if_accepted:terms', ['terms' => 'on']],
    ['required_if_declined:terms', ['terms' => 'off']],
    ['present_if:kind,a', ['kind' => 'a']],
    ['present_unless:kind,a', ['kind' => 'b']],
    ['present_with:a', ['a' => 1]],
    ['present_with_all:a,b', ['a' => 1, 'b' => 2]],
    ['missing_if:kind,a', ['kind' => 'a']],
    ['missing_unless:kind,a', ['kind' => 'b']],
    ['missing_with:a', ['a' => 1]],
    ['missing_with_all:a,b', ['a' => 1, 'b' => 2]],
    ['same:other', ['other' => 'x']],
    ['different:other', ['other' => 'x']],
    ['different:from', ['from' => 'x']],
    ['gt:other', ['other' => 5]],
    ['gte:min', ['min' => 5]],
    ['lt:other', ['other' => 'abcd']],
    ['lte:other', ['other' => [1, 2]]],
    ['integer|gt:other', ['other' => '5']],
    ['after:start', ['start' => '2024-01-10']],
    ['before:start', ['start' => '2024-01-10']],
    ['after_or_equal:start', ['start' => 'garbage']],
    ['date_format:Y-m-d|after:start', ['start' => '2024-01-10']],
    ['confirmed', ['field_confirmation' => 'x']],
    ['confirmed', ['field_confirmation' => 'y']],
    ['exclude_if:driver,sqlite|required|string', ['driver' => 'sqlite']],
    ['exclude_if:driver,sqlite|required|string', ['driver' => 'mysql']],
    ['exclude_unless:driver,sqlite|required', ['driver' => 'mysql']],
    ['exclude_with:other|required', ['other' => 1]],
    ['exclude_without:other|required', []],
    ['in_array:list.*', ['list' => ['x', 'y']]],
];
foreach ($deps as $i => [$rule, $other]) {
    foreach (['missing' => $missing, 'empty' => '', 'x' => 'x', 'n5' => 5, 'date' => '2024-01-12'] as $vname => $value) {
        $data = $other;
        if ($value !== $missing) {
            $data['field'] = $value;
        }
        $cases[] = ['id' => "dep:$i:$rule:$vname", 'data' => $data ?: ['zzz' => 1], 'rules' => ['field' => $rule]];
    }
}

// --- 3. wildcards, nesting, custom messages and attributes ---------------------------
$cases[] = ['id' => 'wild:items', 'data' => ['items' => [['name' => 'ok', 'qty' => 2], ['qty' => 'x'], ['name' => str_repeat('a', 20), 'qty' => -1]]],
    'rules' => ['items' => 'required|array|min:2', 'items.*.name' => 'required|string|max:10', 'items.*.qty' => 'integer|min:0']];
$cases[] = ['id' => 'wild:items-custom', 'data' => ['items' => [['name' => ''], ['name' => 'way too long name']]],
    'rules' => ['items.*.name' => 'required|max:5'],
    'messages' => ['items.*.name.required' => 'Item :index needs a name (position :position).', 'items.*.name.max' => 'The :attribute of the :first-position item is too long.']];
$cases[] = ['id' => 'wild:attributes', 'data' => ['items' => [['name' => '']]],
    'rules' => ['items.*.name' => 'required'], 'attributes' => ['items.*.name' => 'item name']];
$cases[] = ['id' => 'wild:scalar-list', 'data' => ['tags' => ['a', 'b', 'a', 'B', '']], 'rules' => ['tags' => 'array', 'tags.*' => 'string|distinct']];
$cases[] = ['id' => 'wild:distinct-ignore-case', 'data' => ['tags' => ['a', 'A', 'b']], 'rules' => ['tags.*' => 'distinct:ignore_case']];
$cases[] = ['id' => 'wild:distinct-strict', 'data' => ['tags' => ['1', 1, 2]], 'rules' => ['tags.*' => 'distinct:strict']];
$cases[] = ['id' => 'wild:distinct-loose', 'data' => ['tags' => ['1', 1, 2]], 'rules' => ['tags.*' => 'distinct']];
$cases[] = ['id' => 'wild:nested', 'data' => ['a' => ['b' => [['c' => [1, 'x']], ['c' => 'nope']]]], 'rules' => ['a.b.*.c' => 'array', 'a.b.*.c.*' => 'integer']];
$cases[] = ['id' => 'wild:not-array', 'data' => ['items' => 'string'], 'rules' => ['items.*.name' => 'required']];
$cases[] = ['id' => 'wild:empty', 'data' => ['items' => []], 'rules' => ['items' => 'present|array', 'items.*' => 'required|integer']];
$cases[] = ['id' => 'wild:required-if-sibling', 'data' => ['ports' => [['type' => 'tcp'], ['type' => 'udp'], ['type' => 'tcp', 'port' => 80]]],
    'rules' => ['ports.*.type' => 'required|in:tcp,udp', 'ports.*.port' => 'required_if:ports.*.type,tcp|integer']];
$cases[] = ['id' => 'wild:explicit-and-wild', 'data' => ['items' => [['name' => ''], ['name' => '']]], 'rules' => ['items.*.name' => 'required', 'items.0.name' => 'string|min:3']];
$cases[] = ['id' => 'wild:explicit-first', 'data' => ['items' => [['name' => ''], ['name' => '']]], 'rules' => ['items.0.name' => 'string|min:3', 'items.*.name' => 'required']];
$cases[] = ['id' => 'custom:message-rule', 'data' => ['name' => ''], 'rules' => ['name' => 'required'], 'messages' => ['required' => 'Need :attribute!']];
$cases[] = ['id' => 'custom:message-attr-rule', 'data' => ['name' => ''], 'rules' => ['name' => 'required'], 'messages' => ['name.required' => 'Tell us your :ATTRIBUTE.']];
$cases[] = ['id' => 'custom:message-attr-only', 'data' => ['name' => 'x'], 'rules' => ['name' => 'integer|min:5'], 'messages' => ['name' => 'Name is wrong.']];
$cases[] = ['id' => 'custom:message-attr-array', 'data' => ['name' => 'x'], 'rules' => ['name' => 'integer|min:5'], 'messages' => ['name' => ['integer' => 'Whole numbers only.']]];
$cases[] = ['id' => 'custom:message-size-array', 'data' => ['name' => 'abcdef', 'n' => 99], 'rules' => ['name' => 'max:3', 'n' => 'numeric|max:3'], 'messages' => ['max' => ['string' => ':Attribute: at most :max chars.', 'numeric' => ':Attribute: at most :max.']]];
$cases[] = ['id' => 'custom:message-wildcard', 'data' => ['a' => 'xxxx', 'b' => 'yyyy'], 'rules' => ['a' => 'max:2', 'b' => 'max:2'], 'messages' => ['*.max' => 'Too long: :attribute (:max).']];
$cases[] = ['id' => 'custom:attribute', 'data' => ['first_name' => ''], 'rules' => ['first_name' => 'required'], 'attributes' => ['first_name' => 'given name']];
$cases[] = ['id' => 'custom:attribute-ucfirst', 'data' => ['email' => 'nope'], 'rules' => ['email' => 'email'], 'messages' => ['email.email' => ':Attribute and :ATTRIBUTE and :attribute'], 'attributes' => ['email' => 'e-mail address']];
$cases[] = ['id' => 'custom:input', 'data' => ['size' => 'huge', 'on' => true, 'list' => [1]], 'rules' => ['size' => 'in:s,m', 'on' => 'string', 'list' => 'string'], 'messages' => ['size.in' => ':input is not a size (:values).', 'on.string' => 'Got :input.', 'list.string' => 'Got :input.']];
$cases[] = ['id' => 'display:snake', 'data' => ['firstName' => '', 'URLPath' => '', 'api_key_2' => '', 'user.name' => ''], 'rules' => ['firstName' => 'required', 'URLPath' => 'required', 'api_key_2' => 'required']];
$cases[] = ['id' => 'display:nested', 'data' => ['profile' => ['first_name' => '']], 'rules' => ['profile.first_name' => 'required']];
$cases[] = ['id' => 'display:translated', 'data' => ['password' => '', 'email' => '', 'address' => 'x'], 'rules' => ['password' => 'required', 'email' => 'required|email', 'address' => 'integer']];
$cases[] = ['id' => 'display:values', 'data' => ['plan' => 'x', 'enabled' => false], 'rules' => ['plan' => 'in:pro,business', 'other' => 'required_if:enabled,false']];
$cases[] = ['id' => 'multi:errors', 'data' => ['code' => 'ab'], 'rules' => ['code' => 'integer|digits:6|starts_with:9']];
$cases[] = ['id' => 'multi:dedupe', 'data' => ['code' => 'ab'], 'rules' => ['code' => 'integer|integer']];
$cases[] = ['id' => 'bail:stops', 'data' => ['code' => 'ab'], 'rules' => ['code' => 'bail|integer|digits:6']];
$cases[] = ['id' => 'implicit:stops', 'data' => ['code' => ''], 'rules' => ['code' => 'required|integer|digits:6']];
$cases[] = ['id' => 'nullable:null', 'data' => ['a' => null, 'b' => null], 'rules' => ['a' => 'nullable|integer|min:3', 'b' => 'integer|min:3']];
$cases[] = ['id' => 'nullable:empty-string', 'data' => ['a' => ''], 'rules' => ['a' => 'nullable|integer']];
$cases[] = ['id' => 'sometimes:absent', 'data' => ['x' => 1], 'rules' => ['a' => 'sometimes|required|integer', 'x' => 'sometimes|string']];
$cases[] = ['id' => 'sometimes:nested', 'data' => ['meta' => ['a' => null]], 'rules' => ['meta.a' => 'sometimes|required', 'meta.b' => 'sometimes|required']];
$cases[] = ['id' => 'validated:exclude-unvalidated', 'data' => ['tags' => ['a', 'b'], 'opts' => ['x' => 1, 'y' => 2], 'name' => 'n', 'extra' => 'drop'],
    'rules' => ['tags' => 'array', 'tags.*' => 'string', 'opts' => 'array', 'opts.x' => 'integer', 'name' => 'string']];
$cases[] = ['id' => 'validated:array-whole', 'data' => ['opts' => ['x' => 1, 'y' => 2]], 'rules' => ['opts' => 'array']];
$cases[] = ['id' => 'validated:exclude', 'data' => ['a' => 'x', 'b' => 'y', 'driver' => 'sqlite'], 'rules' => ['a' => 'exclude', 'b' => 'exclude_if:driver,sqlite|string', 'driver' => 'string']];
$cases[] = ['id' => 'validated:missing-optional', 'data' => ['a' => 'x'], 'rules' => ['a' => 'string', 'b' => 'nullable|string']];
$cases[] = ['id' => 'array:keys', 'data' => ['cfg' => ['service' => 'x', 'nope' => 1]], 'rules' => ['cfg' => 'array:service,shown,label']];
$cases[] = ['id' => 'array:list-assoc', 'data' => ['a' => ['x' => 1], 'b' => [1, 2]], 'rules' => ['a' => 'list', 'b' => 'list']];
$cases[] = ['id' => 'in:array-values', 'data' => ['perms' => ['read', 'write', 'nuke']], 'rules' => ['perms' => 'array|in:read,write,commands']];
$cases[] = ['id' => 'in:quoted', 'data' => ['v' => 'a,b'], 'rules' => ['v' => 'in:"a,b",c']];
$cases[] = ['id' => 'regex:hash-delim', 'data' => ['m' => 'anthropic:claude-x', 'n' => 'bad model!'], 'rules' => ['m' => 'regex:#^[A-Za-z0-9._:/\[\]-]{1,80}$#', 'n' => 'regex:#^[A-Za-z0-9._:/\[\]-]{1,80}$#']];
$cases[] = ['id' => 'regex:pipe-in-array', 'data' => ['v' => 'b'], 'rules' => ['v' => ['regex:/^(a|b)$/']]];
$cases[] = ['id' => 'regex:trailing-newline', 'data' => ['v' => "123456\n"], 'rules' => ['v' => 'regex:/^\d{6}$/']];
$cases[] = ['id' => 'size:file-kb', 'data' => ['doc' => ['$file' => ['name' => 'a.txt', 'kind' => 'txt', 'kb' => 3]]], 'rules' => ['doc' => 'file|max:2|min:1']];
$cases[] = ['id' => 'file:image-png', 'data' => ['logo' => ['$file' => ['name' => 'logo.png', 'kind' => 'png', 'width' => 20, 'height' => 10]]],
    'rules' => ['logo' => 'image|mimes:png,jpg,jpeg,webp,gif|dimensions:max_width=4000,max_height=4000|max:1024']];
$cases[] = ['id' => 'file:dimensions-fail', 'data' => ['logo' => ['$file' => ['name' => 'logo.png', 'kind' => 'png', 'width' => 300, 'height' => 100]]],
    'rules' => ['logo' => 'dimensions:max_width=200,min_height=150', 'logo2' => 'nullable|image']];
$cases[] = ['id' => 'file:dimensions-ratio', 'data' => ['a' => ['$file' => ['name' => 'a.png', 'kind' => 'png', 'width' => 300, 'height' => 100]], 'b' => ['$file' => ['name' => 'b.gif', 'kind' => 'gif', 'width' => 100, 'height' => 100]]],
    'rules' => ['a' => 'dimensions:ratio=3/1', 'b' => 'dimensions:ratio=3/2,width=100']];
$cases[] = ['id' => 'file:jpg-webp-gif', 'data' => ['a' => ['$file' => ['name' => 'a.jpg', 'kind' => 'jpg', 'width' => 30, 'height' => 40]], 'b' => ['$file' => ['name' => 'b.webp', 'kind' => 'webp', 'width' => 30, 'height' => 40]], 'c' => ['$file' => ['name' => 'c.gif', 'kind' => 'gif']]],
    'rules' => ['a' => 'image|dimensions:width=30,height=40', 'b' => 'image|dimensions:max_width=20', 'c' => 'mimes:png']];
$cases[] = ['id' => 'file:pdf', 'data' => ['doc' => ['$file' => ['name' => 'doc.pdf', 'kind' => 'pdf', 'kb' => 2]]], 'rules' => ['doc' => 'required|file|mimes:pdf|mimetypes:application/pdf|extensions:pdf|max:1']];
$cases[] = ['id' => 'file:not-image', 'data' => ['doc' => ['$file' => ['name' => 'doc.png', 'kind' => 'txt', 'type' => 'image/png']]], 'rules' => ['doc' => 'image|mimes:png|mimetypes:image/*|extensions:png,jpg']];
$cases[] = ['id' => 'file:svg', 'data' => ['icon' => ['$file' => ['name' => 'i.svg', 'kind' => 'svg']]], 'rules' => ['icon' => 'image|dimensions:max_width=1', 'icon2' => 'sometimes|image:allow_svg']];
$cases[] = ['id' => 'file:svg-allowed', 'data' => ['icon' => ['$file' => ['name' => 'i.svg', 'kind' => 'svg']]], 'rules' => ['icon' => 'image:allow_svg|mimes:png,ico,jpg,jpeg,webp,gif']];
$cases[] = ['id' => 'file:php-blocked', 'data' => ['f' => ['$file' => ['name' => 'evil.php', 'kind' => 'txt']]], 'rules' => ['f' => 'mimes:txt|extensions:php']];
$cases[] = ['id' => 'file:not-file', 'data' => ['f' => 'string'], 'rules' => ['f' => 'file|image|mimes:png|dimensions:width=1']];
$cases[] = ['id' => 'file:size-string-type', 'data' => ['f' => ['$file' => ['name' => 'a.txt', 'kind' => 'txt', 'kb' => 5]]], 'rules' => ['f' => 'size:2|between:1,2']];
$cases[] = ['id' => 'date:formats', 'data' => ['a' => '2024-01-15', 'b' => '15.01.2024', 'c' => '01/15/2024', 'd' => 'January 15, 2024', 'e' => '+1 day', 'f' => 'next monday', 'g' => '2024-13-01', 'h' => '2024-01-15T10:00:00Z', 'i' => '20240115', 'j' => '10:30'],
    'rules' => ['a' => 'date', 'b' => 'date', 'c' => 'date', 'd' => 'date', 'e' => 'date', 'f' => 'date', 'g' => 'date', 'h' => 'date', 'i' => 'date', 'j' => 'date']];
$cases[] = ['id' => 'date:compare-words', 'data' => ['a' => 'tomorrow', 'b' => 'yesterday', 'c' => '2026-03-15 12:00:00', 'd' => '2026-03-16', 'e' => '+2 hours'],
    'rules' => ['a' => 'after:today', 'b' => 'before:now', 'c' => 'after_or_equal:now', 'd' => 'after:tomorrow', 'e' => 'before:+1 hour']];
$cases[] = ['id' => 'date:format-compare', 'data' => ['start' => '2024-01-10', 'end' => '2024-01-09'], 'rules' => ['start' => 'date_format:Y-m-d', 'end' => 'date_format:Y-m-d|after_or_equal:start']];
$cases[] = ['id' => 'date:format-variants', 'data' => ['a' => '2024-1-5', 'b' => '05/01/2024', 'c' => '10:30', 'd' => '2024-01-15 10:30'],
    'rules' => ['a' => 'date_format:Y-m-d', 'b' => 'date_format:d/m/Y', 'c' => 'date_format:H:i', 'd' => 'date_format:Y-m-d H:i,Y-m-d']];
$cases[] = ['id' => 'numeric:compare', 'data' => ['a' => '10', 'b' => '9', 'c' => 10, 'd' => '1e2', 'e' => '0.30', 'f' => '-0'],
    'rules' => ['a' => 'numeric|gt:b', 'b' => 'numeric|lt:a', 'c' => 'integer|between:1,10', 'd' => 'numeric|max:100', 'e' => 'decimal:2|multiple_of:0.1', 'f' => 'integer|min:0']];
$cases[] = ['id' => 'numeric:string-size', 'data' => ['a' => '12345', 'b' => 12345], 'rules' => ['a' => 'max:3', 'b' => 'max:3']];
$cases[] = ['id' => 'url:protocols', 'data' => ['a' => 'ftp://x.org', 'b' => 'https://xn--bcher-kva.example/ä?q=1', 'c' => 'https://[::1]:8443/x', 'd' => 'https://user:pa%20ss@host.tld', 'e' => 'http://192.168.0.1', 'f' => 'https://exa mple.com', 'g' => 'mailto://x', 'h' => 'https://sub_domain.example.com'],
    'rules' => ['a' => 'url:http,https', 'b' => 'url', 'c' => 'url', 'd' => 'url', 'e' => 'url:https', 'f' => 'url', 'g' => 'url', 'h' => 'url']];
$cases[] = ['id' => 'ip:variants', 'data' => ['a' => '256.1.1.1', 'b' => '01.1.1.1', 'c' => '2001:db8::1', 'd' => '::ffff:192.168.0.1', 'e' => '1:2:3:4:5:6:7:8:9', 'f' => '1.2.3'],
    'rules' => ['a' => 'ip', 'b' => 'ipv4', 'c' => 'ipv6', 'd' => 'ipv6', 'e' => 'ip', 'f' => 'ip']];
$cases[] = ['id' => 'uuid:versions', 'data' => ['a' => '550e8400-e29b-41d4-a716-446655440000', 'b' => '00000000-0000-0000-0000-000000000000', 'c' => 'not-a-uuid'],
    'rules' => ['a' => 'uuid:4', 'b' => 'uuid:4', 'c' => 'uuid']];
$cases[] = ['id' => 'timezone:variants', 'data' => ['a' => 'UTC', 'b' => 'utc', 'c' => 'America/Argentina/Buenos_Aires', 'd' => 'US/Eastern', 'e' => 'Mars/Phobos'],
    'rules' => ['a' => 'timezone', 'b' => 'timezone', 'c' => 'timezone:all', 'd' => 'timezone', 'e' => 'timezone']];
$cases[] = ['id' => 'stop-on-first', 'data' => ['a' => '', 'b' => ''], 'rules' => ['a' => 'required', 'b' => 'required'], 'stop' => true];

// --- 4. rule objects -----------------------------------------------------------------
$cases[] = ['id' => 'obj:in', 'data' => ['a' => 'z', 'b' => 'x"y'], 'rules' => ['a' => [['$rule' => 'in', 'values' => ['x', 'y']]], 'b' => [['$rule' => 'in', 'values' => ['x"y', 'q']]]]];
$cases[] = ['id' => 'obj:not-in', 'data' => ['name' => 'Admin'], 'rules' => ['name' => ['required', 'string', ['$rule' => 'notIn', 'values' => ['Owner', 'Admin']]]]];
$cases[] = ['id' => 'obj:unique-taken', 'data' => ['email' => 'taken@example.com'], 'rules' => ['email' => ['required', 'email', ['$rule' => 'unique', 'table' => 'people', 'column' => 'email']]]];
$cases[] = ['id' => 'obj:unique-free', 'data' => ['email' => 'free@example.com'], 'rules' => ['email' => ['required', 'email', ['$rule' => 'unique', 'table' => 'people', 'column' => 'email']]]];
$cases[] = ['id' => 'obj:unique-ignore', 'data' => ['email' => 'taken@example.com'], 'rules' => ['email' => [['$rule' => 'unique', 'table' => 'people', 'column' => 'email', 'ignore' => 1]]]];
$cases[] = ['id' => 'obj:unique-ignore-null', 'data' => ['email' => 'taken@example.com'], 'rules' => ['email' => [['$rule' => 'unique', 'table' => 'people', 'column' => 'email', 'ignore' => null]]]];
$cases[] = ['id' => 'obj:unique-where', 'data' => ['name' => 'Ada'], 'rules' => ['name' => [['$rule' => 'unique', 'table' => 'people', 'column' => 'name', 'where' => [['team_id', 2]]]]]];
$cases[] = ['id' => 'obj:unique-where-hit', 'data' => ['name' => 'Ada'], 'rules' => ['name' => [['$rule' => 'unique', 'table' => 'people', 'column' => 'name', 'where' => [['team_id', 1]], 'ignore' => 2]]]];
$cases[] = ['id' => 'obj:unique-guess-column', 'data' => ['email' => 'taken@example.com'], 'rules' => ['email' => 'unique:people']];
$cases[] = ['id' => 'obj:unique-string-ignore', 'data' => ['email' => 'taken@example.com'], 'rules' => ['email' => 'unique:people,email,1']];
$cases[] = ['id' => 'obj:unique-after-error', 'data' => ['email' => 'taken'], 'rules' => ['email' => ['email', ['$rule' => 'unique', 'table' => 'people', 'column' => 'email']]]];
$cases[] = ['id' => 'obj:exists', 'data' => ['a' => 1, 'b' => 9, 'c' => '2', 'd' => 3], 'rules' => [
    'a' => ['integer', ['$rule' => 'exists', 'table' => 'people', 'column' => 'id']],
    'b' => ['integer', ['$rule' => 'exists', 'table' => 'people', 'column' => 'id']],
    'c' => [['$rule' => 'exists', 'table' => 'people', 'column' => 'id', 'where' => [['team_id', 1]]]],
    'd' => [['$rule' => 'exists', 'table' => 'people', 'column' => 'id', 'whereNull' => ['deleted_at']]],
]];
$cases[] = ['id' => 'obj:exists-wildcard', 'data' => ['ids' => [1, 2, 5]], 'rules' => ['ids' => 'array', 'ids.*' => ['integer', 'distinct', ['$rule' => 'exists', 'table' => 'people', 'column' => 'id', 'where' => [['team_id', 1]]]]]];
$cases[] = ['id' => 'obj:exists-array', 'data' => ['ids' => [1, 2], 'more' => [1, 99]], 'rules' => ['ids' => ['array', 'exists:people,id'], 'more' => ['array', 'exists:people,id']]];
$cases[] = ['id' => 'obj:exists-string', 'data' => ['email' => 'gone@example.com'], 'rules' => ['email' => 'exists:people,email,deleted_at,NULL']];
$cases[] = ['id' => 'obj:exists-whereNot', 'data' => ['id' => 2], 'rules' => ['id' => [['$rule' => 'exists', 'table' => 'people', 'column' => 'id', 'whereNotNull' => ['deleted_at']]]]];
$cases[] = ['id' => 'obj:enum', 'data' => ['a' => 'production', 'b' => 'prod', 'c' => null, 'd' => 5, 'e' => 'staging'], 'rules' => [
    'a' => [['$rule' => 'enum']], 'b' => [['$rule' => 'enum']], 'c' => ['nullable', ['$rule' => 'enum']], 'd' => ['required', ['$rule' => 'enum']],
    'e' => [['$rule' => 'enum', 'except' => ['staging']]],
]];
$cases[] = ['id' => 'obj:enum-wild', 'data' => ['perms' => ['production', 'nope']], 'rules' => ['perms.*' => [['$rule' => 'enum', 'only' => ['production']]]]];
$cases[] = ['id' => 'obj:required-if', 'data' => ['a' => '', 'b' => ''], 'rules' => ['a' => [['$rule' => 'requiredIf', 'value' => true], 'nullable', 'integer'], 'b' => [['$rule' => 'requiredIf', 'value' => false], 'nullable', 'integer']]];
$cases[] = ['id' => 'obj:dimensions', 'data' => ['img' => ['$file' => ['name' => 'a.png', 'kind' => 'png', 'width' => 50, 'height' => 50]]], 'rules' => ['img' => [['$rule' => 'dimensions', 'constraints' => ['max_width' => 40, 'max_height' => 60]]]]];
$cases[] = ['id' => 'obj:array-rule', 'data' => ['cfg' => ['a' => 1, 'z' => 2]], 'rules' => ['cfg' => [['$rule' => 'array', 'keys' => ['a', 'b']]]]];
$cases[] = ['id' => 'obj:password-default', 'data' => ['password' => 'short', 'password_confirmation' => 'nope'], 'rules' => ['password' => ['required', 'string', 'max:128', ['$rule' => 'passwordDefault'], 'confirmed']]];
$cases[] = ['id' => 'obj:password-default-ok', 'data' => ['password' => 'longenough', 'password_confirmation' => 'longenough'], 'rules' => ['password' => ['required', 'string', 'max:128', ['$rule' => 'passwordDefault'], 'confirmed']]];
$cases[] = ['id' => 'obj:password-strong', 'data' => ['password' => 'alllowercase'], 'rules' => ['password' => ['required', ['$rule' => 'password', 'min' => 12, 'mixedCase' => true, 'letters' => true, 'numbers' => true, 'symbols' => true]]]];
$cases[] = ['id' => 'obj:password-strong-short', 'data' => ['password' => '12345'], 'rules' => ['password' => [['$rule' => 'password', 'min' => 12, 'mixedCase' => true, 'letters' => true, 'numbers' => true, 'symbols' => true]]]];
$cases[] = ['id' => 'obj:password-strong-ok', 'data' => ['password' => 'Abcdefgh12!x'], 'rules' => ['password' => [['$rule' => 'password', 'min' => 12, 'mixedCase' => true, 'letters' => true, 'numbers' => true, 'symbols' => true, 'uncompromised' => true]]]];
$cases[] = ['id' => 'obj:password-pwned', 'data' => ['password' => 'Password123!'], 'rules' => ['password' => [['$rule' => 'password', 'min' => 8, 'uncompromised' => true]]]];
$cases[] = ['id' => 'obj:password-missing', 'data' => ['x' => 1], 'rules' => ['password' => [['$rule' => 'password', 'min' => 8]]]];
$cases[] = ['id' => 'obj:password-nullable', 'data' => ['password' => null], 'rules' => ['password' => ['nullable', ['$rule' => 'password', 'min' => 8]]]];
$cases[] = ['id' => 'obj:password-array', 'data' => ['password' => ['x']], 'rules' => ['password' => [['$rule' => 'password', 'min' => 8, 'max' => 10]]]];
$cases[] = ['id' => 'obj:password-custom-attr', 'data' => ['new_password' => 'abc'], 'rules' => ['new_password' => [['$rule' => 'password', 'min' => 8, 'numbers' => true]]], 'attributes' => ['new_password' => 'new secret'], 'messages' => ['new_password.min' => 'Longer please (:min).']];
$cases[] = ['id' => 'obj:closure', 'data' => ['a' => 'bad', 'b' => 'good', 'c' => ''], 'rules' => ['a' => [['$rule' => 'closure', 'fail' => 'The :attribute is bad.']], 'b' => [['$rule' => 'closure', 'fail' => 'x']], 'c' => [['$rule' => 'closure', 'fail' => 'x']]]];
$cases[] = ['id' => 'obj:closure-custom-message', 'data' => ['a' => 'bad'], 'rules' => ['a' => ['string', ['$rule' => 'closure', 'fail' => 'Original.']]], 'messages' => ['a' => 'Overridden :attribute.']];
$cases[] = ['id' => 'obj:closure-keyed', 'data' => ['a' => 'x'], 'rules' => ['a' => [['$rule' => 'closureKeyed', 'key' => 'other.field', 'fail' => 'The :attribute broke.']]]];
$cases[] = ['id' => 'obj:closure-translate', 'data' => ['a_field' => 'x'], 'rules' => ['a_field' => [['$rule' => 'closureTranslate', 'fail' => 'validation.unique']]]];
$cases[] = ['id' => 'obj:closure-translate-json', 'data' => ['a' => 'x'], 'rules' => ['a' => [['$rule' => 'closureTranslate', 'fail' => 'Enter a name without a web address.']]]];
$cases[] = ['id' => 'obj:closure-wild', 'data' => ['list' => ['ok', 'bad']], 'rules' => ['list.*' => [['$rule' => 'closure', 'fail' => 'Entry :attribute (:index) is bad.']]]];
$cases[] = ['id' => 'app:person-name', 'data' => ['a' => 'Ada Lovelace', 'b' => 'visit www.spam.com', 'c' => 'me@x.io', 'd' => 'Dr. J. R. R. Tolkien', 'e' => 'spam.co', 'f' => 'http://x'], 'rules' => [
    'a' => [['$rule' => 'personName']], 'b' => [['$rule' => 'personName']], 'c' => [['$rule' => 'personName']], 'd' => [['$rule' => 'personName']], 'e' => [['$rule' => 'personName']], 'f' => [['$rule' => 'personName']],
]];
$cases[] = ['id' => 'app:unique-email', 'data' => ['a' => ' owner@example.COM ', 'b' => 'new@example.com', 'c' => 'owner@example.com', 'd' => 5], 'rules' => [
    'a' => [['$rule' => 'uniqueEmail']], 'b' => [['$rule' => 'uniqueEmail']], 'c' => [['$rule' => 'uniqueEmail', 'ignore' => 7]], 'd' => [['$rule' => 'uniqueEmail']],
]];
$cases[] = ['id' => 'app:not-disposable', 'data' => ['a' => 'x@mailinator.com', 'b' => 'x@sub.yopmail.com', 'c' => 'x@example.com', 'd' => 'no-at-sign'], 'rules' => [
    'a' => [['$rule' => 'notDisposableEmail']], 'b' => [['$rule' => 'notDisposableEmail']], 'c' => [['$rule' => 'notDisposableEmail']], 'd' => [['$rule' => 'notDisposableEmail']],
]];

// --- 5. more parsing edges ------------------------------------------------------------
$dateStrings = ['2024-01-15 10:00', '15 January 2024', 'Jan 15 2024', 'January 2024', 'next friday', 'last day of next month', '@1700000000',
    '2024-01-15T10:00:00.123456Z', 'now', 'today', 'midnight', 'noon', '2024/01/15', '01/15/24', 'Monday', 'tomorrow noon', '+1 week 2 days',
    '3 days ago', '2024-W03', '10am', '10:30 pm', 'yesterday 14:00', 'first monday of january 2025', '2024-01-15 25:00', '2024-00-10', '31.12.2023',
    '2023-02-29', '2024-02-29', 'Sat, 13 Jan 2024 10:00:00 +0000', '2024-01-15 10:00:00 EST', '1 year', 'last month', 'x', 'start', '', '0000-00-00',
    '2024-1-5', '5-1-2024', '24-01-15', 'tomorrow 9:00', '12/31', 'Dec 31', '2024-12-31 23:59:59.999', '1700000000', '20240115T1000'];
foreach ($dateStrings as $i => $str) {
    $cases[] = ['id' => "datestr:$i:$str", 'data' => ['a' => $str, 'b' => $str, 'c' => $str, 'd' => $str],
        'rules' => ['a' => 'date', 'b' => 'after:2024-01-01', 'c' => 'before:2026-03-15 13:00', 'd' => 'after_or_equal:'.$str], 'locales' => ['en']];
}
$numbers = ['1.0', '+1', ' 1', '1 ', '0x1A', '9223372036854775807', '9223372036854775808', '-0', '٣', '1e400', '1e5', '.5', '5.', '0.1', '00', '-', '1_000', 1.5, -0.5, 1e20, 0.30000000000000004];
foreach ($numbers as $i => $n) {
    $cases[] = ['id' => "num:$i", 'data' => ['a' => $n, 'b' => $n, 'c' => $n, 'd' => $n, 'e' => $n, 'f' => $n, 'g' => $n],
        'rules' => ['a' => 'integer', 'b' => 'numeric|min:1', 'c' => 'numeric|max:1000', 'd' => 'decimal:0,1', 'e' => 'in:1,5,0.5', 'f' => 'digits_between:1,3', 'g' => 'numeric|multiple_of:0.5'], 'locales' => ['en']];
}
$cases[] = ['id' => 'in:types', 'data' => ['a' => 1, 'b' => true, 'c' => 1.0, 'd' => null, 'e' => '1 '], 'rules' => ['a' => 'in:1,2', 'b' => 'in:1,2', 'c' => 'in:1,2', 'd' => 'nullable|in:1', 'e' => 'in:1,2']];
$cases[] = ['id' => 'escaped-dot', 'data' => ['a.b' => 'x', 'c' => ['d' => 'y']], 'rules' => ['a\.b' => 'integer', 'c.d' => 'integer']];
$cases[] = ['id' => 'escaped-dot-validated', 'data' => ['a.b' => 5], 'rules' => ['a\.b' => 'integer']];
$cases[] = ['id' => 'missing-parent', 'data' => ['x' => 1], 'rules' => ['meta.name' => 'required', 'meta.tags.*' => 'required']];
$cases[] = ['id' => 'unicode-attribute', 'data' => ['größe' => ''], 'rules' => ['größe' => 'required']];
$cases[] = ['id' => 'nested-validated', 'data' => ['items' => [['id' => 1, 'x' => 'drop'], ['id' => 2]], 'top' => ['a' => 1, 'b' => 2]], 'rules' => ['items' => 'array', 'items.*.id' => 'integer', 'top.a' => 'integer']];
$cases[] = ['id' => 'list-validated', 'data' => ['ids' => [3, 1, 2]], 'rules' => ['ids' => 'list', 'ids.*' => 'integer']];
$cases[] = ['id' => 'required-array-empty-nested', 'data' => ['a' => [[]], 'b' => ['x' => []]], 'rules' => ['a.*' => 'required', 'b.x' => 'required|array']];
$cases[] = ['id' => 'distinct-nested', 'data' => ['rows' => [['k' => 'a'], ['k' => 'b'], ['k' => 'a']]], 'rules' => ['rows.*.k' => 'distinct']];
$cases[] = ['id' => 'gt-array-field', 'data' => ['a' => [1, 2, 3], 'b' => [1], 'c' => 'abc', 'd' => 'ab'], 'rules' => ['a' => 'array|gt:b', 'c' => 'gt:d', 'b' => 'array|gte:a']];
$cases[] = ['id' => 'lt-numeric-strings', 'data' => ['a' => '9', 'b' => '10'], 'rules' => ['a' => 'lt:b', 'b' => 'numeric|lte:a']];
$cases[] = ['id' => 'size-file-message', 'data' => ['f' => ['$file' => ['name' => 'a.txt', 'kind' => 'txt', 'kb' => 4]]], 'rules' => ['f' => 'file|size:1|max:2|min:8|between:1,2|gt:1']];
$cases[] = ['id' => 'sometimes:callback', 'data' => ['type' => 'tcp', 'port' => ''], 'rules' => ['type' => 'string'], 'sometimes' => [['port', 'required|integer', 'type', 'tcp'], ['host', 'required', 'type', 'udp']]];
$cases[] = ['id' => 'sometimes:wildcard', 'data' => ['rows' => [['kind' => 'a', 'v' => ''], ['kind' => 'b', 'v' => '']]], 'rules' => [], 'sometimes' => [['rows.*.v', 'required', 'kind', 'a']]];
$cases[] = ['id' => 'after:adds', 'data' => ['a' => 'x'], 'rules' => ['a' => 'string'], 'after' => [['a', 'Something else is wrong.'], ['b', 'And here.']]];
$cases[] = ['id' => 'after:with-errors', 'data' => ['a' => 5], 'rules' => ['a' => 'string'], 'after' => [['a', 'Second.'], ['a', 'Second.']]];
$cases[] = ['id' => 'custom-values', 'data' => ['plan' => 'x', 'kind' => 'p'], 'rules' => ['plan' => 'in:p,b', 'other' => 'required_if:kind,p'], 'values' => ['plan' => ['p' => 'Pro', 'b' => 'Business'], 'kind' => ['p' => 'Pro']]];
$cases[] = ['id' => 'translated-values', 'data' => ['a' => 'z'], 'rules' => ['a' => 'in:yes,no'], 'messages' => ['a.in' => ':input / :values']];
$cases[] = ['id' => 'index-position', 'data' => ['g' => [['i' => [['n' => ''], ['n' => '']]], ['i' => [['n' => '']]]]], 'rules' => ['g.*.i.*.n' => 'required'],
    'messages' => ['g.*.i.*.n.required' => ':index :position :ordinal-position :first-index :second-index :second-position :third-index :other-index :Index']];
$cases[] = ['id' => 'ordinal-big', 'data' => ['l' => array_fill(0, 23, '')], 'rules' => ['l.*' => 'required'], 'messages' => ['l.*.required' => ':ordinal-position'], 'locales' => ['en']];
$cases[] = ['id' => 'array-rule-in-list-validated', 'data' => ['cfg' => ['a' => 1, 'b' => ['c' => 2]]], 'rules' => ['cfg' => 'array', 'cfg.b' => 'array', 'cfg.b.c' => 'integer']];
$cases[] = ['id' => 'nullable-sometimes-exists', 'data' => ['m' => null, 'n' => ''], 'rules' => ['m' => ['sometimes', 'nullable', 'integer', ['$rule' => 'exists', 'table' => 'people', 'column' => 'id']], 'n' => ['nullable', 'string', ['$rule' => 'exists', 'table' => 'people', 'column' => 'email']]]];
$cases[] = ['id' => 'unique-int-ignore-string', 'data' => ['email' => 'taken@example.com'], 'rules' => ['email' => [['$rule' => 'unique', 'table' => 'people', 'column' => 'email', 'ignore' => '1']]]];
$cases[] = ['id' => 'unique-where-not', 'data' => ['email' => 'taken@example.com'], 'rules' => ['email' => [['$rule' => 'unique', 'table' => 'people', 'column' => 'email', 'whereNot' => [['team_id', 1]]]]]];
$cases[] = ['id' => 'exists-where-false', 'data' => ['id' => 1], 'rules' => ['id' => [['$rule' => 'exists', 'table' => 'people', 'column' => 'id', 'where' => [['team_id', false]]]]]];
$cases[] = ['id' => 'enum-int', 'data' => ['a' => ['production'], 'b' => true], 'rules' => ['a' => [['$rule' => 'enum']], 'b' => [['$rule' => 'enum']]]];

foreach ($cases as $i => $case) {
    $cases[$i]['locales'] ??= ['en', 'de'];
}

return $cases;
