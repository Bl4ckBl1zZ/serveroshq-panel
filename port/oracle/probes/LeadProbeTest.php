<?php
/*
 * Oracle probe: runs inside Laravel's TestCase (phpunit.xml env, RefreshDatabase) and
 * writes what PHP produced to port/oracle/probes/out/<name>.json, for fixtures.
 *   port/oracle/run.sh vendor/bin/pest port/oracle/probes/LeadProbeTest.php
 * Copy this file, seed, make requests with $this->get(...), and call probe_dump().
 */

use App\Models\User;
use App\Models\Workspace;

uses(Tests\TestCase::class, Illuminate\Foundation\Testing\RefreshDatabase::class);

function probe_dump(string $name, mixed $data): void
{
    @mkdir(__DIR__.'/out', 0777, true);
    file_put_contents(__DIR__."/out/{$name}.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
}

/** The Inertia page object of a response (props after a full visit). */
function probe_page(Illuminate\Testing\TestResponse $response): array
{
    return $response->viewData('page');
}

test('login page props', function () {
    probe_dump('login', probe_page($this->get('/login'))['props']);
});

test('workspace page props', function () {
    $this->travelTo(Carbon\CarbonImmutable::parse('2026-12-03T10:00:00Z'));
    $workspace = Workspace::factory()->create(['name' => 'Acme', 'slug' => 'acme']);
    probe_dump('workspace-to-page-props', $workspace->toPageProps());
});
