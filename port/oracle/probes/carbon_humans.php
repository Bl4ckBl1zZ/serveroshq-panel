<?php
// diffForHumans() in each app locale, for next/tests/fixtures/laravel/carbon_locales.json.
require __DIR__.'/../../../vendor/autoload.php';
$app = require __DIR__.'/../../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
use Illuminate\Support\Carbon;
use Carbon\CarbonInterface;
$now = Carbon::parse('2026-06-15 12:00:00', 'UTC');
Carbon::setTestNow($now);
$cases = [];
$units = ['seconds' => [0, 1, 2, 5, 30], 'minutes' => [1, 2, 5], 'hours' => [1, 2, 5], 'days' => [1, 2, 5], 'weeks' => [1, 2], 'months' => [1, 2, 5], 'years' => [1, 2, 5]];
foreach (['en', 'de', 'es', 'hi', 'ko', 'zh-CN'] as $locale) {
    app()->setLocale($locale);
    foreach ($units as $unit => $counts) {
        foreach ($counts as $n) {
            $past = $now->copy()->sub($unit, $n);
            $future = $now->copy()->add($unit, $n);
            $cases[] = [$locale, $past->toIso8601String(), null, 'auto', false, $past->diffForHumans()];
            $cases[] = [$locale, $future->toIso8601String(), null, 'auto', false, $future->diffForHumans()];
            $cases[] = [$locale, $past->toIso8601String(), null, 'auto', true, $past->diffForHumans(['short' => true])];
            $cases[] = [$locale, $past->toIso8601String(), null, 'absolute', false, $past->diffForHumans(syntax: CarbonInterface::DIFF_ABSOLUTE)];
            $cases[] = [$locale, $past->toIso8601String(), $now->toIso8601String(), 'auto', false, $past->diffForHumans($now)];
            $cases[] = [$locale, $future->toIso8601String(), $now->toIso8601String(), 'auto', false, $future->diffForHumans($now)];
        }
    }
}
echo json_encode(['now' => $now->toIso8601String(), 'cases' => $cases], JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE);
