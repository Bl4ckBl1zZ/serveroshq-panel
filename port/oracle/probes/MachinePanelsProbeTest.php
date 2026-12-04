<?php
/*
 * Oracle probe for the ui-machine-panels pages, with data the e2e database lacks:
 *   port/oracle/run.sh vendor/bin/pest port/oracle/probes/MachinePanelsProbeTest.php
 * Writes port/oracle/probes/out/machine-settings*.json and ssh-access-approval*.json: the props
 * MachineSettingsController@show and MachineSshAccessController@show send. The Playwright spec
 * next/e2e/specs/ui-machine-panels.spec.ts renders the React pages with them.
 */

use App\Models\Machine;
use App\Models\MachineSshAccess;
use App\Models\User;
use App\Models\Workspace;
use App\Support\Machines\SshAccess;
use Illuminate\Support\Str;

uses(Tests\TestCase::class, Illuminate\Foundation\Testing\RefreshDatabase::class);

function machine_panels_dump(string $name, mixed $data): void
{
    @mkdir(__DIR__.'/out', 0777, true);
    file_put_contents(__DIR__."/out/{$name}.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
}

function machine_panels_seed(): array
{
    $workspace = Workspace::factory()->create(['name' => 'Acme', 'slug' => 'acme']);
    $workspace->owner->forceFill(['name' => 'Olive Owner', 'email' => 'olive@acme.dev'])->save();
    $machine = Machine::factory()->for($workspace)->create(['name' => 'web-1', 'provider' => 'Hetzner', 'ip_address' => '203.0.113.20', 'environment' => 'production']);
    $machine->forceFill([
        'uid' => (string) Str::uuid(),
        'daemon_version' => 'v0.2.0',
        'last_seen_at' => now(),
        'region' => 'fsn1',
        'facts' => ['os' => 'Ubuntu', 'os_version' => '24.04', 'hosting' => ['provider' => 'Hetzner', 'region' => 'fsn1', 'instance_type' => 'CX32'],
            'interfaces' => [['name' => 'eth0', 'addresses' => ['203.0.113.20/24']], ['name' => 'ens10', 'addresses' => ['10.0.0.2/32']]]],
        'log_skip' => ['services' => ['nginx'], 'patterns' => [['service' => null, 'pattern' => 'password=\\S+']]],
        'updates_count' => 3,
        'inventory' => ['scanned_at' => 1764700000, 'complete' => true, 'services' => [
            ['key' => 'systemd:nginx.service', 'name' => 'nginx', 'kind' => 'proxy', 'manager' => 'systemd', 'status' => 'running', 'ports' => [80, 443], 'confidence' => 95],
            ['key' => 'docker:aaa', 'name' => '/shop', 'kind' => 'app', 'manager' => 'docker', 'status' => 'running', 'ports' => [3000], 'confidence' => 99, 'details' => ['image' => 'ghcr.io/acme/shop:1']],
            ['key' => 'docker:bbb', 'name' => 'postgres', 'kind' => 'database', 'manager' => 'docker', 'status' => 'exited', 'ports' => [5432], 'confidence' => 95, 'details' => ['image' => 'postgres:17']],
        ]],
    ])->save();

    return [$workspace, $machine->fresh()];
}

test('machine settings props', function () {
    $this->travelTo(Carbon\CarbonImmutable::parse('2026-12-03T10:00:00Z'));
    [$workspace, $machine] = machine_panels_seed();
    $url = $workspace->url()."/machines/{$machine->id}/settings";

    machine_panels_dump('machine-settings', $this->actingAs($workspace->owner)->get($url)->assertOk()->viewData('page'));

    $partial = $this->actingAs($workspace->owner)->get($url, [
        'X-Inertia' => 'true', 'X-Inertia-Version' => (string) \Inertia\Inertia::getVersion(), 'X-Inertia-Partial-Component' => 'workspace/MachineSettings', 'X-Inertia-Partial-Data' => 'collectedData,skippedLogs',
    ])->assertOk()->json();
    machine_panels_dump('machine-settings-partial', $partial);
});

test('ssh access approval props', function () {
    $this->travelTo(Carbon\CarbonImmutable::parse('2026-12-03T10:00:00Z'));
    [$workspace, $machine] = machine_panels_seed();
    $member = User::factory()->create(['name' => 'Maya Patel', 'email' => 'maya@acme.dev']);
    $workspace->members()->attach($member, ['role' => 'member']);

    $key = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAID3ubrWIidC40h+ZxYSYIaudOGNpgpQmmMymSHis6Jzp maya@laptop';
    $parsed = SshAccess::parseKey($key);
    $row = new MachineSshAccess;
    $row->forceFill([
        'workspace_id' => $workspace->id, 'machine_id' => $machine->id, 'user_id' => $member->id,
        'email' => $member->email, 'name' => $member->name, 'external' => false, 'login' => 'serveros',
        'public_key' => $key, 'key_type' => $parsed['type'] ?? null, 'fingerprint' => $parsed['fingerprint'] ?? null, 'key_comment' => $parsed['comment'] ?? null,
        'state' => MachineSshAccess::REQUESTED, 'requested_at' => now()->subHours(2), 'note' => 'Checking the queue',
    ])->save();

    $url = $workspace->url()."/machines/{$machine->id}/access/{$row->id}";
    machine_panels_dump('ssh-access-approval', $this->actingAs($workspace->owner)->get($url)->assertOk()->viewData('page'));
    machine_panels_dump('ssh-access-approval-member', $this->actingAs($member)->get($url)->assertOk()->viewData('page'));
});
