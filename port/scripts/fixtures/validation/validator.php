<?php

/**
 * Runs Laravel's Validator over a broad matrix of (data, rules, messages,
 * attributes) in several locales and writes what it says:
 * next/tests/fixtures/validation/validator.json
 *   [{id, locale, data, rules, messages, attributes, errors, validated}]
 *
 *   port/oracle/run.sh php port/scripts/fixtures/validation/validator.php
 *
 * Rules that are objects are written as specs both sides decode:
 *   {"$rule": "in", "values": [...]}            Rule::in
 *   {"$rule": "notIn", "values": [...]}         Rule::notIn
 *   {"$rule": "unique", "table", "column", "ignore"?, "idColumn"?, "where"?: [[col, val]], "whereNull"?: [col], "whereNot"?: [[col,val]]}
 *   {"$rule": "exists", "table", "column", "where"?, "whereNull"?, "whereNotNull"?}
 *   {"$rule": "enum", "enum": "MachineEnvironment", "only"?: [...], "except"?: [...]}
 *   {"$rule": "requiredIf", "value": bool}
 *   {"$rule": "dimensions", "constraints": {...}}
 *   {"$rule": "array", "keys": [...]}
 *   {"$rule": "password", "min": 8, "mixedCase"?, "letters"?, "numbers"?, "symbols"?, "uncompromised"?, "max"?}
 *   {"$rule": "passwordDefault"}
 *   {"$rule": "closure", "fail": "message"}              fails when value === "bad"
 *   {"$rule": "closureKeyed", "key": "...", "fail": "message"} fails always with $fail(key, message)
 *   {"$rule": "closureTranslate", "fail": "validation.unique"} fails always, ->translate()
 *   {"$rule": "personName"} / {"$rule": "uniqueEmail", "ignore"?: id} / {"$rule": "notDisposableEmail"}
 * Files in data: {"$file": {"name", "kind": png|jpg|gif|webp|pdf|txt|svg, "width"?, "height"?, "kb"?}}
 * become uploads; the fixture stores their bytes as {"$file": {"name", "type", "base64"}}.
 */

declare(strict_types=1);

use App\Enums\MachineEnvironment;
use App\Rules\NotDisposableEmail;
use App\Rules\PersonName;
use App\Rules\UniqueEmail;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Date;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\Rule;
use Illuminate\Validation\Rules\Password;
use Illuminate\Contracts\Validation\UncompromisedVerifier;

require __DIR__.'/bootstrap.php';

const NOW = '2026-03-15 12:00:00';
Carbon::setTestNow(NOW);
Date::setTestNow(NOW);

// Tables for unique/exists (the TS test creates the same ones).
Schema::create('people', function ($t) {
    $t->id();
    $t->string('email');
    $t->string('name')->nullable();
    $t->integer('team_id')->nullable();
    $t->timestamp('deleted_at')->nullable();
});
DB::table('people')->insert([
    ['id' => 1, 'email' => 'taken@example.com', 'name' => 'Ada', 'team_id' => 1, 'deleted_at' => null],
    ['id' => 2, 'email' => 'other@example.com', 'name' => 'Bob', 'team_id' => 2, 'deleted_at' => null],
    ['id' => 3, 'email' => 'gone@example.com', 'name' => 'Cy', 'team_id' => 1, 'deleted_at' => '2024-01-01 00:00:00'],
]);
Schema::create('users', function ($t) {
    $t->id();
    $t->string('email');
});
DB::table('users')->insert([['id' => 7, 'email' => 'Owner@Example.com']]);

// Like tests/TestCase.php: MX lookups never leave the process.
app()->instance(App\Support\Auth\MailExchangers::class, new class extends App\Support\Auth\MailExchangers
{
    public function for(string $domain): array
    {
        return [];
    }
});

app()->instance(UncompromisedVerifier::class, new class implements UncompromisedVerifier
{
    public function verify($data)
    {
        return ! in_array($data['value'], ['Password123!', 'password'], true);
    }
});

function file_spec_to_upload(array $spec): array
{
    $dir = sys_get_temp_dir().'/vfix';
    @mkdir($dir);
    $path = $dir.'/'.bin2hex(random_bytes(6));
    $kind = $spec['kind'];
    $w = $spec['width'] ?? 10;
    $h = $spec['height'] ?? 10;
    if (in_array($kind, ['png', 'jpg', 'gif', 'webp'], true)) {
        $img = imagecreatetruecolor($w, $h);
        imagefill($img, 0, 0, imagecolorallocate($img, 200, 30, 30));
        match ($kind) {
            'png' => imagepng($img, $path),
            'jpg' => imagejpeg($img, $path),
            'gif' => imagegif($img, $path),
            'webp' => imagewebp($img, $path),
        };
    } elseif ($kind === 'pdf') {
        file_put_contents($path, "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n".str_repeat(' ', ($spec['kb'] ?? 1) * 1024));
    } elseif ($kind === 'svg') {
        file_put_contents($path, '<svg xmlns="http://www.w3.org/2000/svg" width="'.$w.'" height="'.$h.'"><rect width="10" height="10"/></svg>');
    } else {
        file_put_contents($path, str_repeat('hello world ', (int) max(1, ($spec['kb'] ?? 1) * 1024 / 12)));
    }
    $type = $spec['type'] ?? match ($kind) {
        'png' => 'image/png', 'jpg' => 'image/jpeg', 'gif' => 'image/gif', 'webp' => 'image/webp',
        'pdf' => 'application/pdf', 'svg' => 'image/svg+xml', default => 'text/plain',
    };

    return ['upload' => new UploadedFile($path, $spec['name'], $type, null, true), 'fixture' => ['$file' => ['name' => $spec['name'], 'type' => $type, 'base64' => base64_encode((string) file_get_contents($path))]]];
}

/** Replaces file specs with uploads (PHP side) and with byte fixtures (JSON side). */
function prepare_data(mixed $data): array
{
    if (is_array($data) && isset($data['$file'])) {
        $made = file_spec_to_upload($data['$file']);

        return [$made['upload'], $made['fixture']];
    }
    if (is_array($data)) {
        $php = [];
        $json = [];
        foreach ($data as $k => $v) {
            [$php[$k], $json[$k]] = prepare_data($v);
        }

        return [$php, $json];
    }

    return [$data, $data];
}

function build_rule(mixed $spec): mixed
{
    if (! is_array($spec) || ! isset($spec['$rule'])) {
        return $spec;
    }
    switch ($spec['$rule']) {
        case 'in': return Rule::in($spec['values']);
        case 'notIn': return Rule::notIn($spec['values']);
        case 'unique':
        case 'exists':
            $rule = $spec['$rule'] === 'unique' ? Rule::unique($spec['table'], $spec['column'] ?? 'NULL') : Rule::exists($spec['table'], $spec['column'] ?? 'NULL');
            foreach ($spec['where'] ?? [] as [$c, $v]) {
                $rule->where($c, $v);
            }
            foreach ($spec['whereNot'] ?? [] as [$c, $v]) {
                $rule->whereNot($c, $v);
            }
            foreach ($spec['whereNull'] ?? [] as $c) {
                $rule->whereNull($c);
            }
            foreach ($spec['whereNotNull'] ?? [] as $c) {
                $rule->whereNotNull($c);
            }
            if (array_key_exists('ignore', $spec)) {
                $rule->ignore($spec['ignore'], $spec['idColumn'] ?? null);
            }

            return $rule;
        case 'enum':
            $rule = Rule::enum(MachineEnvironment::class);
            if (isset($spec['only'])) {
                $rule->only(array_map(fn ($v) => MachineEnvironment::from($v), $spec['only']));
            }
            if (isset($spec['except'])) {
                $rule->except(array_map(fn ($v) => MachineEnvironment::from($v), $spec['except']));
            }

            return $rule;
        case 'requiredIf': return Rule::requiredIf($spec['value']);
        case 'dimensions': return Rule::dimensions($spec['constraints']);
        case 'array': return Rule::array($spec['keys']);
        case 'passwordDefault': return Password::default();
        case 'password':
            $p = Password::min($spec['min']);
            foreach (['mixedCase', 'letters', 'numbers', 'symbols', 'uncompromised'] as $m) {
                if (! empty($spec[$m])) {
                    $p->{$m}();
                }
            }
            if (isset($spec['max'])) {
                $p->max($spec['max']);
            }

            return $p;
        case 'closure':
            $message = $spec['fail'];

            return function (string $attribute, mixed $value, Closure $fail) use ($message) {
                if ($value === 'bad') {
                    $fail($message);
                }
            };
        case 'closureKeyed':
            return function (string $attribute, mixed $value, Closure $fail) use ($spec) {
                $fail($spec['key'], $spec['fail']);
            };
        case 'closureTranslate':
            return function (string $attribute, mixed $value, Closure $fail) use ($spec) {
                $fail($spec['fail'])->translate();
            };
        case 'personName': return new PersonName;
        case 'uniqueEmail': return new UniqueEmail($spec['ignore'] ?? null);
        case 'notDisposableEmail': return new NotDisposableEmail;
    }
    throw new RuntimeException('Unknown rule spec '.$spec['$rule']);
}

function build_rules(array $rules): array
{
    $out = [];
    foreach ($rules as $attribute => $set) {
        if (is_array($set) && ! isset($set['$rule'])) {
            $out[$attribute] = array_map('build_rule', $set);
        } else {
            $out[$attribute] = build_rule($set);
        }
    }

    return $out;
}

$cases = require __DIR__.'/cases.php';

$fixture = [];
foreach ($cases as $case) {
    foreach ($case['locales'] ?? ['en', 'de'] as $locale) {
        app()->setLocale($locale);
        [$phpData, $jsonData] = prepare_data($case['data']);
        $validator = Validator::make($phpData, build_rules($case['rules']), $case['messages'] ?? [], $case['attributes'] ?? []);
        if (! empty($case['stop'])) {
            $validator->stopOnFirstFailure();
        }
        foreach ($case['sometimes'] ?? [] as [$attribute, $rules, $field, $equals]) {
            $validator->sometimes($attribute, $rules, fn ($input, $item) => (is_object($item) ? $item->{$field} : ($input->{$field} ?? null)) === $equals);
        }
        foreach ($case['after'] ?? [] as [$key, $message]) {
            $validator->after(fn ($v) => $v->errors()->add($key, $message));
        }
        if (isset($case['values'])) {
            $validator->setValueNames($case['values']);
        }
        $entry = [
            'id' => $case['id'],
            'stop' => ! empty($case['stop']),
            'sometimes' => $case['sometimes'] ?? [],
            'after' => $case['after'] ?? [],
            'values' => $case['values'] ?? new stdClass,
            'locale' => $locale,
            'data' => $jsonData === [] ? new stdClass : $jsonData,
            'rules' => $case['rules'],
            'messages' => ($case['messages'] ?? []) ?: new stdClass,
            'attributes' => ($case['attributes'] ?? []) ?: new stdClass,
        ];
        try {
            $fails = $validator->fails();
            $entry['errors'] = $validator->errors()->toArray() ?: new stdClass;
            $entry['validated'] = $fails ? null : ($validator->validated() ?: new stdClass);
        } catch (Throwable $e) {
            $entry['exception'] = get_class($e).': '.$e->getMessage();
        }
        $fixture[] = $entry;
    }
}
app()->setLocale('en');

write_json('next/tests/fixtures/validation/validator.json', ['now' => NOW, 'cases' => $fixture]);
fwrite(STDERR, count($fixture)." cases\n");
