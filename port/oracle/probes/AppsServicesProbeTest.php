<?php
/*
 * Oracle probe for the ui-apps-services pages, whose loaders (ServiceController@index,
 * MachineServiceController@show) aren't ported yet:
 *   port/oracle/run.sh vendor/bin/pest port/oracle/probes/AppsServicesProbeTest.php
 * Writes port/oracle/probes/out/apps-services-*.json: the Inertia pages those loaders send.
 * The Playwright spec next/e2e/specs/ui-apps-services.spec.ts renders the React pages with them
 * (copied to next/tests/fixtures/ui-apps-services/).
 */

use App\Models\DaemonJob;
use App\Models\Machine;
use App\Models\Workspace;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Str;

uses(Tests\TestCase::class, Illuminate\Foundation\Testing\RefreshDatabase::class);

function apps_services_dump(string $name, mixed $data): void
{
    @mkdir(__DIR__.'/out', 0777, true);
    file_put_contents(__DIR__."/out/apps-services-{$name}.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
}

/** @return array{0: Workspace, 1: Machine} */
function apps_services_seed(): array
{
    config()->set('daemon.commands_enabled', true);
    config()->set('daemon.gateway_internal_url', 'http://127.0.0.1:8090');
    config()->set('daemon.gateway_secret', 'test-gateway-secret');
    config()->set('services.github.token', null);
    Http::fake(['*' => Http::response(null, 404)]);

    $workspace = Workspace::factory()->create(['name' => 'Acme', 'slug' => 'acme']);
    $machine = Machine::factory()->for($workspace)->create(['name' => 'web-1', 'provider' => 'Hetzner', 'ip_address' => '203.0.113.20', 'environment' => 'production']);
    $machine->forceFill([
        'uid' => (string) Str::uuid(),
        'daemon_version' => 'v0.2.0',
        'last_seen_at' => now(),
        'app_settings' => ['shop' => ['branch' => 'release']],
        'facts' => ['os' => 'Ubuntu', 'os_version' => '24.04', 'memory_bytes' => 8 * 1024 ** 3],
        'inventory' => ['scanned_at' => now()->timestamp, 'complete' => true, 'services' => [
            ['key' => 'systemd:nginx.service', 'name' => 'nginx', 'kind' => 'web_server', 'manager' => 'systemd', 'status' => 'running', 'ports' => [80, 443], 'confidence' => 95],
            ['key' => 'docker:aaa', 'name' => '/blog', 'kind' => 'app', 'manager' => 'docker', 'status' => 'running', 'ports' => [3000], 'confidence' => 99, 'details' => ['image' => 'ghcr.io/acme/blog:1']],
            ['key' => 'docker:bbb', 'name' => 'postgres', 'kind' => 'database', 'manager' => 'docker', 'status' => 'exited', 'ports' => [5432], 'confidence' => 95, 'details' => ['image' => 'postgres:17']],
        ]],
    ])->save();

    // An app whose only deploy failed: the app tabs (deploys, settings) and the failure.
    DaemonJob::query()->create([
        'id' => (string) Str::uuid(), 'machine_id' => $machine->id, 'user_id' => $workspace->owner_id, 'kind' => 'deploy', 'service' => 'shop',
        'state' => 'failed', 'phase' => 'health', 'finished_at' => now(),
        'error' => ['phase' => 'health', 'message' => 'health check failed: returned HTTP 404'],
        'command' => ['timeout_secs' => 1800, 'job' => [
            'type' => 'deploy', 'service' => 'shop', 'repo' => 'https://github.com/acme/shop', 'commit' => str_repeat('a', 40),
            'dockerfile' => 'Dockerfile', 'files' => [], 'domains' => ['shop.example.com'], 'port' => 8080,
            'env' => ['PORT' => '8080', 'NEXT_PUBLIC_API' => 'https://api'],
            'health' => ['path' => '/', 'expected_status' => 200, 'timeout_secs' => 30, 'retries' => 5],
        ]],
    ]);

    return [$workspace, $machine->fresh()];
}

test('services and service pages', function () {
    $this->travelTo(Carbon\CarbonImmutable::parse('2026-12-03T10:00:00Z'));
    $this->withoutVite();
    [$workspace, $machine] = apps_services_seed();
    $owner = $workspace->owner;
    $base = $workspace->url();

    apps_services_dump('index', $this->actingAs($owner)->get("{$base}/services")->assertOk()->viewData('page'));
    apps_services_dump('container', $this->actingAs($owner)->get("{$base}/machines/{$machine->id}/services/docker:aaa")->assertOk()->viewData('page'));
    apps_services_dump('systemd', $this->actingAs($owner)->get("{$base}/machines/{$machine->id}/services/systemd:nginx.service")->assertOk()->viewData('page'));
    apps_services_dump('app', $this->actingAs($owner)->get("{$base}/machines/{$machine->id}/services/app:shop")->assertOk()->viewData('page'));

    // The deferred props the page asks for once it has rendered.
    apps_services_dump('app-deferred', $this->actingAs($owner)->get("{$base}/machines/{$machine->id}/services/app:shop", [
        'X-Inertia' => 'true', 'X-Inertia-Version' => (string) \Inertia\Inertia::getVersion(), 'X-Inertia-Partial-Component' => 'workspace/ServiceShow', 'X-Inertia-Partial-Data' => 'messages,deployHistory',
    ])->assertOk()->json());
});
