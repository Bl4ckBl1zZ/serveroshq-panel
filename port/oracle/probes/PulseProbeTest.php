<?php
/*
 * Oracle probe for the Pulse port (next/src/server/support/Pulse): what Pulse's database
 * storage writes for a fixed set of entries, what its read queries answer, and what the
 * request recorders write for a real request. Run with Pulse on:
 *   ORACLE_ENV="-e PULSE_ENABLED=true" port/oracle/run.sh vendor/bin/pest port/oracle/probes/PulseProbeTest.php
 * Writes port/oracle/probes/out/pulse-*.json.
 */

use App\Models\User;
use Carbon\CarbonImmutable;
use Carbon\CarbonInterval;
use Illuminate\Support\Facades\DB;
use Laravel\Pulse\Facades\Pulse;

uses(Tests\TestCase::class, Illuminate\Foundation\Testing\RefreshDatabase::class);

function pulse_probe_dump(string $name, mixed $data): void
{
    @mkdir(__DIR__.'/out', 0777, true);
    file_put_contents(__DIR__."/out/{$name}.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
}

function pulse_probe_tables(): array
{
    $rows = fn (string $table) => DB::table($table)->orderBy('id')->get()->map(fn ($r) => (array) $r)->all();

    return [
        'pulse_entries' => $rows('pulse_entries'),
        'pulse_aggregates' => $rows('pulse_aggregates'),
        'pulse_values' => $rows('pulse_values'),
    ];
}

function pulse_probe_seed(int $t): void
{
    Pulse::record('slow_request', json_encode(['GET', '/über/x', 'Closure']), 1500, $t - 30)->max()->count();
    Pulse::record('slow_request', json_encode(['GET', '/über/x', 'Closure']), 2500, $t - 10)->max()->count();
    Pulse::record('slow_request', json_encode(['POST', 'serveros.test/login', 'App\Http\Controllers\X@store']), 1200, $t - 7200)->max()->count();
    Pulse::record('slow_request', json_encode(['GET', '/old', 'Closure']), 3000, $t - 3 * 86400)->max()->count();
    Pulse::record('cpu', 'srv-1', 50, $t)->avg()->onlyBuckets();
    Pulse::record('cpu', 'srv-1', 71, $t - 5)->avg()->onlyBuckets();
    Pulse::record('memory', 'srv-1', 2048, $t - 5)->avg()->onlyBuckets();
    Pulse::record('cpu', 'srv-1', 20, $t - 4000)->avg()->onlyBuckets();
    foreach ([0, 1, 2] as $i) {
        Pulse::record('user_request', '1', null, $t - $i)->count();
    }
    Pulse::record('user_request', '2', null, $t - 4000)->count();
    Pulse::record('cache_hit', 'k1', null, $t)->count();
    Pulse::record('cache_hit', 'k1', null, $t - 100)->count();
    Pulse::record('cache_miss', 'k1', null, $t)->count();
    Pulse::record('cache_miss', 'k2', null, $t - 4000)->count();
    Pulse::record('processed', 'database:default', null, $t)->count()->onlyBuckets();
    Pulse::record('queued', 'database:default', null, $t - 61)->count()->onlyBuckets();
    Pulse::record('x', 'k', 5, $t)->sum()->min()->max();
    Pulse::record('x', 'k', 3, $t)->sum()->min()->max();
    Pulse::record('plain', 'k', 9, $t);
    Pulse::set('system', 'srv-1', json_encode(['name' => 'srv 1', 'cpu' => 1]), $t - 20);
    Pulse::set('system', 'srv-1', json_encode(['name' => 'srv 1', 'cpu' => 50]), $t);
    Pulse::set('system', 'srv-2', '{"name":"two"}', $t - 100);
    Pulse::ingest();
}

test('pulse storage', function () {
    $this->travelTo(CarbonImmutable::parse('2026-12-03T10:00:37Z'));
    $t = CarbonImmutable::now()->getTimestamp();
    pulse_probe_seed($t);
    pulse_probe_dump('pulse-storage', ['now' => $t, ...pulse_probe_tables()]);

    $reads = [];
    foreach (['1h' => 1, '6h' => 6, '24h' => 24, '7d' => 168] as $label => $hours) {
        $interval = CarbonInterval::hours($hours);
        $reads[$label] = [
            'aggregate_max' => Pulse::aggregate('slow_request', ['max', 'count'], $interval, 'max')->map(fn ($r) => (array) $r)->all(),
            'aggregate_count' => Pulse::aggregate('slow_request', ['max', 'count'], $interval, 'count')->map(fn ($r) => (array) $r)->all(),
            'aggregate_user' => Pulse::aggregate('user_request', 'count', $interval, limit: 10)->map(fn ($r) => (array) $r)->all(),
            'aggregate_x' => Pulse::aggregate('x', ['sum', 'min', 'max'], $interval)->map(fn ($r) => (array) $r)->all(),
            'aggregate_types' => Pulse::aggregateTypes(['cache_hit', 'cache_miss'], 'count', $interval)->map(fn ($r) => (array) $r)->all(),
            'aggregate_total' => Pulse::aggregateTotal(['cache_hit', 'cache_miss'], 'count', $interval)->all(),
            'aggregate_total_single' => Pulse::aggregateTotal('user_request', 'count', $interval),
            'graph_cpu' => Pulse::graph(['cpu', 'memory'], 'avg', $interval)->toArray(),
            'graph_queues' => Pulse::graph(['queued', 'processing', 'processed', 'released', 'failed'], 'count', $interval)->toArray(),
        ];
    }
    $reads['values'] = Pulse::values('system')->map(fn ($r) => (array) $r)->all();
    $reads['values_keys'] = Pulse::values('system', ['srv-2'])->map(fn ($r) => (array) $r)->all();
    pulse_probe_dump('pulse-reads', $reads);
});

test('pulse trim', function () {
    $this->travelTo(CarbonImmutable::parse('2026-12-03T10:00:37Z'));
    $t = CarbonImmutable::now()->getTimestamp();
    pulse_probe_seed($t);
    $this->travelTo(CarbonImmutable::parse('2026-12-03T10:00:37Z')->addHours(2));
    app(Laravel\Pulse\Contracts\Storage::class)->trim();
    pulse_probe_dump('pulse-trim', pulse_probe_tables());
});

test('pulse request recorders', function () {
    $this->travelTo(CarbonImmutable::parse('2026-12-03T10:00:37Z'));
    config([
        'pulse.recorders.'.Laravel\Pulse\Recorders\SlowRequests::class.'.threshold' => 0,
    ]);
    $user = User::factory()->create();
    $this->actingAs($user)->get('/settings/profile');
    $this->get('/login');
    $this->get('/nowhere-at-all');
    pulse_probe_dump('pulse-requests', ['user_id' => $user->id, ...pulse_probe_tables()]);
});

test('pulse read sql', function () {
    $this->travelTo(CarbonImmutable::parse('2026-12-03T10:00:37Z'));
    $queries = [];
    DB::listen(function ($q) use (&$queries) {
        $queries[] = ['sql' => $q->sql, 'bindings' => $q->bindings];
    });
    $interval = CarbonInterval::hours(1);
    Pulse::aggregate('slow_request', ['max', 'count'], $interval, 'max');
    Pulse::aggregateTypes(['cache_hit', 'cache_miss'], 'count', $interval);
    Pulse::aggregateTotal(['cache_hit', 'cache_miss'], 'count', $interval);
    Pulse::aggregateTotal('user_request', 'count', $interval);
    Pulse::graph(['cpu', 'memory'], 'avg', $interval);
    Pulse::values('system', ['a']);
    Pulse::record('x', 'k', 5)->sum()->min()->max()->avg()->count();
    Pulse::set('v', 'k', 'x');
    Pulse::ingest();
    app(Laravel\Pulse\Contracts\Storage::class)->trim();
    pulse_probe_dump('pulse-sql', $queries);
});
