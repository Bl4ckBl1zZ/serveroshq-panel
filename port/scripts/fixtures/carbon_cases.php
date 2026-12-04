<?php
/*
 * Carbon fixtures (Laravel's Illuminate\Support\Carbon, Carbon 3, UTC, locale en).
 *   port/oracle/run.sh php port/scripts/fixtures/carbon_cases.php > next/tests/fixtures/laravel/carbon.json
 */
require __DIR__.'/../../../vendor/autoload.php';

use Carbon\CarbonInterface;
use Illuminate\Support\Carbon;

date_default_timezone_set('UTC');
$now = Carbon::parse('2026-12-03 10:00:00');
Carbon::setTestNow($now);

$humans = [];
$offsets = [0, 1, 30, 59, 60, 61, 90, 119, 120, 3599, 3600, 5400, 7199, 86399, 86400, 172800, 6 * 86400, 7 * 86400, 13 * 86400, 14 * 86400, 27 * 86400, 28 * 86400, 29 * 86400, 30 * 86400, 31 * 86400, 45 * 86400, 59 * 86400, 60 * 86400, 364 * 86400, 365 * 86400, 366 * 86400, 730 * 86400, 1000 * 86400];
foreach ($offsets as $s) {
    foreach ([-1, 1] as $sign) {
        $at = $now->copy()->addSeconds($sign * $s);
        $humans[] = [
            'offset' => $sign * $s,
            'default' => $at->diffForHumans(),
            'short' => $at->diffForHumans(['short' => true]),
            'absolute' => $at->diffForHumans(syntax: CarbonInterface::DIFF_ABSOLUTE),
            'other' => $at->diffForHumans($now),
        ];
    }
}
// Calendar-sensitive spans.
$spans = [];
foreach ([['2026-01-31 00:00:00', '2026-03-01 00:00:00'], ['2026-02-28 12:00:00', '2026-03-28 11:59:59'], ['2025-12-03 10:00:00', '2026-12-03 09:59:59'], ['2026-11-03 10:00:00', '2026-12-03 10:00:00'], ['2026-11-04 10:00:00', '2026-12-03 10:00:00'], ['2024-02-29 00:00:00', '2025-02-28 00:00:00'], ['2026-12-03 10:00:00.250000', '2026-12-03 10:00:01.100000']] as [$a, $b]) {
    $ca = Carbon::parse($a);
    $cb = Carbon::parse($b);
    $spans[] = ['a' => $a, 'b' => $b, 'a_vs_b' => $ca->diffForHumans($cb), 'b_vs_a' => $cb->diffForHumans($ca), 'diffInSeconds' => $ca->diffInSeconds($cb), 'diffInDays' => $ca->diffInDays($cb), 'diffInMinutes' => $cb->diffInMinutes($ca)];
}

$at = Carbon::parse('2026-03-07 14:05:09.123456');
$formats = [];
foreach (['D j M Y, H:i', 'H:i', 'M j H:i', 'Y', 'Y-m', 'Y-m-d H:i:s', 'Y-m-d H:i:s.u', 'Y-m-d', 'Y-m-d-His', 'Y-m-d\TH:i:s.v\Z', 'Ymd', 'Ymd\THis\Z', 'j F', 'j M H:i', 'j M Y H:i', 'j M Y', 'j M Y, H:i', 'j M', 'j M, H:i', 'j', 'l jS \of F Y h:i:s A', 'N w z W t L y a g G h U e T P O c r'] as $f) {
    $formats[] = ['format' => $f, 'result' => $at->format($f)];
}

$out = [
    'now' => $now->toIso8601String(),
    'humans' => $humans,
    'spans' => $spans,
    'formats' => $formats,
    'strings' => [
        'toIso8601String' => $at->toIso8601String(),
        'toIso8601ZuluString' => $at->toIso8601ZuluString(),
        'toDateString' => $at->toDateString(),
        'toDateTimeString' => $at->toDateTimeString(),
        'toAtomString' => $at->toAtomString(),
        'toDayDateTimeString' => $at->toDayDateTimeString(),
        'toFormattedDateString' => $at->toFormattedDateString(),
        'toRfc7231String' => $at->toRfc7231String(),
        'json' => json_decode(json_encode(['at' => $at]), true)['at'],
        'json_whole_second' => json_decode(json_encode(['at' => $now]), true)['at'],
        'toString' => (string) $at,
    ],
    'arithmetic' => [
        'addMonth from Jan 31' => Carbon::parse('2026-01-31 08:00:00')->addMonth()->toDateTimeString(),
        'addMonthsNoOverflow from Jan 31' => Carbon::parse('2026-01-31 08:00:00')->addMonthsNoOverflow(1)->toDateTimeString(),
        'subMonth from Mar 31' => Carbon::parse('2026-03-31 08:00:00')->subMonth()->toDateTimeString(),
        'addYear from Feb 29' => Carbon::parse('2024-02-29 08:00:00')->addYear()->toDateTimeString(),
        'startOfWeek' => $at->copy()->startOfWeek()->toDateTimeString(),
        'endOfWeek' => $at->copy()->endOfWeek()->format('Y-m-d H:i:s.u'),
        'startOfMonth' => $at->copy()->startOfMonth()->toDateTimeString(),
        'endOfMonth' => $at->copy()->endOfMonth()->format('Y-m-d H:i:s.u'),
        'startOfDay' => $at->copy()->startOfDay()->format('Y-m-d H:i:s.u'),
        'endOfDay' => $at->copy()->endOfDay()->format('Y-m-d H:i:s.u'),
        'startOfHour' => $at->copy()->startOfHour()->toDateTimeString(),
        'startOfMinute' => $at->copy()->startOfMinute()->format('Y-m-d H:i:s.u'),
        'setTime' => $at->copy()->setTime(9, 30)->format('Y-m-d H:i:s.u'),
        'setTimestamp' => $at->copy()->setTimestamp(1700000000)->toIso8601String(),
        'dayOfWeekIso' => $at->dayOfWeekIso,
        'dayOfWeek' => $at->dayOfWeek,
        'dayOfYear' => $at->dayOfYear,
        'createFromTimestamp' => Carbon::createFromTimestamp(1700000000)->toIso8601String(),
        'createFromTimestampMs' => Carbon::createFromTimestampMs(1700000000123)->format('Y-m-d H:i:s.v'),
        'max' => $now->copy()->max(Carbon::parse('2027-01-01'))->toDateTimeString(),
        'min' => $now->copy()->min(Carbon::parse('2027-01-01'))->toDateTimeString(),
    ],
    'diffs' => [
        'past.diffInSeconds(now)' => $now->copy()->subSeconds(90)->diffInSeconds(),
        'now.diffInSeconds(past)' => $now->diffInSeconds($now->copy()->subSeconds(90)),
        'now.diffInSeconds(past, absolute)' => $now->diffInSeconds($now->copy()->subSeconds(90), true),
        'past.diffInMinutes()' => $now->copy()->subSeconds(90)->diffInMinutes(),
        'past.diffInDays()' => $now->copy()->subHours(36)->diffInDays(),
        'future.diffInHours()' => $now->copy()->addMinutes(90)->diffInHours(),
    ],
    'parse' => [
        '2026-12-03' => Carbon::parse('2026-12-03')->toIso8601String(),
        '2026-12-03 10:11:12' => Carbon::parse('2026-12-03 10:11:12')->toIso8601String(),
        '2026-12-03T10:11:12+02:00' => Carbon::parse('2026-12-03T10:11:12+02:00')->utc()->toIso8601String(),
        '2026-12-03T10:11:12.5Z' => Carbon::parse('2026-12-03T10:11:12.5Z')->format('Y-m-d H:i:s.u'),
        'tomorrow' => Carbon::parse('tomorrow')->toIso8601String(),
        '+2 hours' => Carbon::parse('+2 hours')->toIso8601String(),
        '3 days ago' => Carbon::parse('3 days ago')->toIso8601String(),
        '@1700000000' => Carbon::parse('@1700000000')->toIso8601String(),
    ],
];

echo json_encode($out, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION)."\n";
