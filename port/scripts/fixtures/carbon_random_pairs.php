<?php
/*
 * diffForHumans for seeded random date pairs (month ends, leap years, sub-day gaps), both
 * directions, to check carbon.ts beyond the hand-picked boundaries.
 *   port/oracle/run.sh php port/scripts/fixtures/carbon_random_pairs.php > next/tests/fixtures/laravel/carbon_pairs.json
 */
require __DIR__.'/../../../vendor/autoload.php';

use Carbon\CarbonInterface;
use Illuminate\Support\Carbon;

date_default_timezone_set('UTC');
mt_srand(20261203);
$pairs = [];
$monthEnds = ['01-31', '02-28', '02-29', '03-31', '04-30', '05-31', '06-30', '08-31', '09-30', '10-31', '11-30', '12-31', '03-01', '01-01'];
for ($i = 0; $i < 500; $i++) {
    $year = mt_rand(2023, 2029);
    $md = $i % 3 === 0 ? $monthEnds[mt_rand(0, count($monthEnds) - 1)] : sprintf('%02d-%02d', mt_rand(1, 12), mt_rand(1, 28));
    if ($md === '02-29' && ! Carbon::create($year)->isLeapYear()) {
        $md = '02-28';
    }
    $a = Carbon::parse(sprintf('%d-%s %02d:%02d:%02d', $year, $md, mt_rand(0, 23), mt_rand(0, 59), mt_rand(0, 59)));
    $span = match ($i % 5) {
        0 => mt_rand(1, 86400 * 2),
        1 => mt_rand(86400 * 20, 86400 * 40),
        2 => mt_rand(86400 * 300, 86400 * 400),
        3 => mt_rand(1, 86400 * 3000),
        default => mt_rand(86400 * 55, 86400 * 70),
    };
    $b = $a->copy()->addSeconds($span);
    $pairs[] = [
        'a' => $a->toDateTimeString(),
        'b' => $b->toDateTimeString(),
        'a_vs_b' => $a->diffForHumans($b),
        'b_vs_a' => $b->diffForHumans($a),
        'a_short_abs' => $a->diffForHumans($b, ['short' => true, 'syntax' => CarbonInterface::DIFF_ABSOLUTE]),
    ];
}
echo json_encode($pairs, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES)."\n";
