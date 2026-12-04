<?php
/*
 * Oracle probe for the workspace home (WorkspaceHomeController), the setup guide page
 * (SetupGuideController) and the welcome page (WorkspaceWelcomeController@show):
 *   port/oracle/run.sh vendor/bin/pest port/oracle/probes/WorkspaceHomeProbeTest.php
 * Writes port/oracle/probes/out/workspace-home-*.json; the seeds are mirrored in
 * next/tests/Unit/Http/WorkspaceHomeProps.test.ts (fixtures in next/tests/fixtures/home/).
 */

use App\Models\AgentFix;
use App\Models\Backup;
use App\Models\BackupDestination;
use App\Models\Machine;
use App\Models\MachinePackageUpdate;
use App\Models\MachineVulnerability;
use App\Models\User;
use App\Models\Vulnerability;
use App\Models\Workspace;
use App\Support\Health\WorkspaceHealth;
use App\Support\Updates\PanelUpdates;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;

uses(Tests\TestCase::class, Illuminate\Foundation\Testing\RefreshDatabase::class);

function home_probe_dump(string $name, mixed $data): void
{
    @mkdir(__DIR__.'/out', 0777, true);
    file_put_contents(__DIR__."/out/{$name}.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
}

/** The page's own props (not the shared ones, nor `workspace`). */
function home_probe_props(Illuminate\Testing\TestResponse $response, array $keys): array
{
    $page = $response->viewData('page');

    return ['component' => $page['component'], 'props' => array_intersect_key($page['props'], array_flip($keys))];
}

const HOME_KEYS = ['overview', 'issues', 'busiest', 'security', 'backups', 'panelUpdate', 'supportAsk'];

function home_probe_owner(): User
{
    return User::factory()->create(['name' => 'Ada Owner', 'email' => 'ada@example.com']);
}

test('workspace home props, busy', function () {
    $this->travelTo(Carbon\CarbonImmutable::parse('2026-12-03T10:00:00Z'));
    $owner = home_probe_owner();
    $workspace = Workspace::factory()->for($owner, 'owner')->create(['name' => 'Acme', 'slug' => 'acme']);
    $base = ['workspace_id' => $workspace->id, 'ip_address' => '198.51.100.1', 'provider' => 'Hetzner', 'environment' => 'production', 'services_count' => 2, 'memory_used_mb' => 1024, 'cpu_percent' => null, 'last_backup_at' => now()->subHours(3)];
    $svc = fn (string $key, string $status, string $kind = 'app', array $details = []) => ['key' => $key, 'name' => $key, 'kind' => $kind, 'manager' => 'docker', 'status' => $status, 'ports' => [], 'details' => $details];

    Machine::query()->forceCreate([...$base, 'id' => 101, 'name' => 'app-01', 'uid' => 'uid-101', 'last_seen_at' => now()->subSeconds(10), 'cpu_percent' => 42.5,
        'services_count' => 3, 'hidden_services' => ['docker:hidden'], 'updates_checked_at' => now()->subHours(2), 'backup_destination_id' => null, 'backup_schedule' => 'daily',
        'inventory' => ['scanned_at' => 1, 'complete' => true, 'listeners' => [], 'services' => [
            $svc('docker:a', 'running'), $svc('docker:b', 'stopped'), $svc('docker:hidden', 'running'), 'junk',
        ]]]);
    Machine::query()->forceCreate([...$base, 'id' => 102, 'name' => 'db-01', 'uid' => 'uid-102', 'last_seen_at' => now()->subMinutes(5), 'cpu_percent' => 77,
        'backup_schedule' => 'weekly',
        'inventory' => ['scanned_at' => 1, 'complete' => true, 'listeners' => [], 'services' => [
            $svc('docker:pg', 'running', 'database', ['managed' => 'true']), $svc('docker:redis', 'running', 'database', ['managed' => 'true']),
        ]]]);
    Machine::query()->forceCreate([...$base, 'id' => 103, 'name' => 'Demo-01', 'cpu_percent' => 12.5, 'backup_schedule' => 'daily', 'updates_checked_at' => now()->subHour()]);
    Machine::query()->forceCreate([...$base, 'id' => 104, 'name' => 'web-02', 'uid' => 'uid-104', 'last_seen_at' => null, 'cpu_percent' => 5, 'backup_schedule' => 'off']);
    Machine::query()->forceCreate([...$base, 'id' => 105, 'name' => 'tight', 'uid' => 'uid-105', 'last_seen_at' => now()->subSeconds(40), 'cpu_percent' => 12.5,
        'memory_used_mb' => 3994, 'facts' => ['memory_bytes' => 4 << 30], 'backup_schedule' => 'daily']);
    Machine::query()->forceCreate([...$base, 'id' => 106, 'name' => 'full', 'uid' => 'uid-106', 'last_seen_at' => now(), 'cpu_percent' => 77,
        'disks' => [['mount' => '/', 'used' => 76 << 30, 'total' => 80 << 30]], 'disk_percent' => 95, 'backup_schedule' => 'daily', 'last_backup_at' => now()->subDays(3)]);
    Machine::query()->forceCreate([...$base, 'id' => 107, 'name' => 'elsewhere', 'workspace_id' => Workspace::factory()->create()->id, 'cpu_percent' => 99]);

    $destination = function (int $id, string $name, string $type, ?string $endpoint, ?int $machine = null) use ($workspace) {
        $d = new BackupDestination(['name' => $name, 'type' => $type, 'settings' => $endpoint === null ? null : ['endpoint' => $endpoint, 'region' => 'auto', 'bucket' => 'b', 'access_key' => 'k', 'secret_key' => 's', 'path_style' => true, 'prefix' => ''], 'machine_id' => $machine]);
        $d->id = $id;
        $d->workspace_id = $workspace->id;
        $d->save();
    };
    $destination(501, 'R2', 's3', 'https://acc123.r2.cloudflarestorage.com');
    $destination(502, 'MinIO', 's3', 'minio.local:9000');
    $destination(503, 'Box', 'sftp', null, 101);
    $destination(504, 'Blank', 's3', '');
    $destination(505, 'Local', 's3', 'http://localhost:9000/bucket');
    foreach ([101 => 503, 102 => 501, 103 => 502, 104 => 504, 105 => 505, 106 => 501] as $id => $to) {
        Machine::query()->whereKey($id)->update(['backup_destination_id' => $to]);
    }
    $backup = function (int $machine, string $state, string $trigger, $at) {
        $b = new Backup(['service' => 'docker:a', 'service_name' => 'a', 'trigger' => $trigger, 'state' => $state]);
        $b->machine_id = $machine;
        $b->created_at = $at;
        $b->save();
    };
    $backup(102, 'failed', 'scheduled', now()->subHours(5));
    $backup(102, 'succeeded', 'manual', now()->subHours(1));
    $backup(105, 'failed', 'manual', now()->subHours(2));
    $backup(101, 'failed', 'scheduled', now()->subDays(20));
    $backup(101, 'succeeded', 'pre-restore', now()->subMinutes(5));

    $monitor = fn (array $attrs, array $daily = []) => tap($workspace->monitors()->create([
        'type' => 'http', 'url' => 'https://x.example.com/', 'interval_seconds' => 60, 'timeout_seconds' => 10, ...$attrs,
    ]))->forceFill(['daily' => $daily])->save();
    $monitor(['name' => 'Shop', 'status' => 'down', 'status_changed_at' => now()->subMinutes(75), 'ssl_expires_at' => now()->subDays(2)],
        [now()->toDateString() => [1440, 1437, 0], now()->subDays(29)->toDateString() => [1440, 1440, 0], now()->subDays(30)->toDateString() => [1440, 0, 0]]);
    $monitor(['name' => 'API', 'status' => 'up', 'ssl_expires_at' => now()->addDays(5)], [now()->subDay()->toDateString() => [700, 699, 0]]);
    $monitor(['name' => 'Old', 'status' => 'down', 'paused' => true, 'last_error' => 'Gone.'], [now()->toDateString() => [10, 0, 0]]);
    $shop = $workspace->monitors()->where('name', 'Shop')->value('id');

    $integration = DB::table('integrations')->insertGetId(['workspace_id' => $workspace->id, 'provider' => 'pagerduty', 'label' => 'PD', 'credentials' => 'x', 'fingerprint' => 'f', 'status' => 'connected', 'created_at' => now(), 'updated_at' => now()]);
    $other = DB::table('integrations')->insertGetId(['workspace_id' => Workspace::factory()->create()->id, 'provider' => 'pagerduty', 'label' => 'PD', 'credentials' => 'x', 'fingerprint' => 'g', 'status' => 'connected', 'created_at' => now(), 'updated_at' => now()]);
    $incident = fn (int $integration, string $key, ?string $open, ?string $externalKey, ?string $url) => DB::table('integration_incidents')->insert([
        'integration_id' => $integration, 'key' => $key, 'open_key' => $open, 'kind' => 'monitor', 'title' => "Incident {$key}", 'external_key' => $externalKey, 'external_url' => $url, 'opened_at' => now(), 'created_at' => now(), 'updated_at' => now(),
    ]);
    $incident($integration, 'a', "monitor:{$shop}", 'PD-1', 'https://pd.example.com/1');
    $incident($integration, 'b', 'machine:102', null, 'https://pd.example.com/2');
    $incident($other, 'c', 'machine:106', 'X', 'https://pd.example.com/3');

    AgentFix::query()->create(['workspace_id' => $workspace->id, 'machine_id' => 101, 'state' => 'needs_approval', 'title' => null])->forceFill(['created_at' => now()->subHour()])->save();
    AgentFix::query()->create(['workspace_id' => $workspace->id, 'machine_id' => 101, 'state' => 'needs_approval', 'title' => 'nginx is stale'])->forceFill(['created_at' => now()->subMinutes(10)])->save();
    AgentFix::query()->create(['workspace_id' => $workspace->id, 'machine_id' => 101, 'state' => 'done', 'title' => 'done one']);

    $v = fn (string $cve, string $severity, bool $exploited = false) => Vulnerability::query()->create(['cve' => $cve, 'severity' => $severity, 'exploited' => $exploited]);
    $h1 = $v('CVE-1', 'high');
    $h2 = $v('CVE-2', 'high');
    $m1 = $v('CVE-3', 'medium', true);
    $c1 = $v('CVE-4', 'critical');
    $find = fn (int $machine, Vulnerability $vuln, string $source, $resolved = null) => MachineVulnerability::query()->create(['machine_id' => $machine, 'vulnerability_id' => $vuln->id, 'source' => $source, 'packages' => [$source], 'detected_at' => now(), 'resolved_at' => $resolved]);
    foreach ([106, 101, 102] as $machine) {
        $find($machine, $h1, 'openssl');
        $find($machine, $h2, 'openssl');
    }
    $find(103, $h1, 'curl');
    $find(103, $h2, 'curl');
    $find(105, $m1, 'sudo');
    $find(105, $c1, 'linux', now());
    $find(107, $c1, 'linux');
    foreach ([[101, 'openssl'], [102, 'openssl'], [101, 'curl']] as [$machine, $name]) {
        MachinePackageUpdate::query()->create(['machine_id' => $machine, 'name' => $name, 'installed' => '1', 'candidate' => '2', 'security' => true]);
    }

    // Seen and put aside: stays hidden while its "since" doesn't change.
    app(WorkspaceHealth::class)->dismiss($workspace, ['machine-105-memory']);

    home_probe_dump('workspace-home-busy', home_probe_props($this->actingAs($owner)->get('https://'.$workspace->host().'/acme'), HOME_KEYS));
    $owner->forceFill(['locale' => 'es'])->save();
    home_probe_dump('workspace-home-busy-es', home_probe_props($this->actingAs($owner->fresh())->get('https://'.$workspace->host().'/acme'), ['issues']));
    $owner->forceFill(['locale' => 'en'])->save();

    // Each destination's logo, one at a time (only three are drawn).
    $logos = [];
    foreach ([501, 502, 503, 504, 505] as $to) {
        Machine::query()->whereKey(106)->update(['backup_destination_id' => $to]);
        Machine::query()->whereKeyNot(106)->update(['backup_destination_id' => null]);
        $logos[] = $this->actingAs($owner)->get('https://'.$workspace->host().'/acme')->viewData('page')['props']['backups']['destinations'];
    }
    home_probe_dump('workspace-home-logos', $logos);
});

test('workspace home props, empty and self-hosted', function () {
    $this->travelTo(Carbon\CarbonImmutable::parse('2026-12-03T10:00:00Z'));
    $owner = home_probe_owner();
    $workspace = Workspace::factory()->for($owner, 'owner')->create(['name' => 'Acme', 'slug' => 'acme']);
    home_probe_dump('workspace-home-empty', home_probe_props($this->actingAs($owner)->get('https://'.$workspace->host().'/acme'), HOME_KEYS));

    $version = tempnam(sys_get_temp_dir(), 'version');
    file_put_contents($version, "1.2.0\n");
    config(['serveros.edition' => 'self-hosted', 'serveros.updates.version_file' => $version]);
    $workspace->forceFill(['created_at' => now()->subDays(10)])->save();
    Machine::query()->forceCreate(['workspace_id' => $workspace->id, 'name' => 'one', 'ip_address' => '198.51.100.1', 'provider' => 'Hetzner', 'environment' => 'production', 'services_count' => 0, 'cpu_percent' => 3]);
    Cache::forever(PanelUpdates::LATEST, ['release' => ['version' => 'v1.10.0', 'url' => 'https://example.com/r', 'publishedAt' => null], 'checkedAt' => now()->getTimestamp(), 'reached' => true]);
    $response = $this->actingAs($owner)->get($workspace->url());
    home_probe_dump('workspace-home-self-hosted', [...home_probe_props($response, HOME_KEYS), 'status' => $response->status()]);
});

test('setup guide and welcome props', function () {
    $this->travelTo(Carbon\CarbonImmutable::parse('2026-12-03T10:00:00Z'));
    $owner = home_probe_owner();
    $workspace = Workspace::factory()->for($owner, 'owner')->create(['name' => 'Acme', 'slug' => 'acme']);
    $teammate = User::factory()->create(['name' => 'Bo Mate', 'email' => 'bo@example.com']);
    $workspace->members()->attach($teammate, ['role' => 'admin', 'created_at' => now()->addMinute()]);
    $svc = fn (string $key, string $name, string $status, ?string $image = null) => ['key' => $key, 'name' => $name, 'kind' => 'app', 'manager' => 'docker', 'status' => $status, 'ports' => [], 'details' => $image === null ? [] : ['image' => $image]];
    $base = ['workspace_id' => $workspace->id, 'ip_address' => '198.51.100.1', 'environment' => 'production', 'services_count' => 2, 'cpu_percent' => 3];
    Machine::query()->forceCreate([...$base, 'id' => 201, 'name' => 'a', 'provider' => 'Hetzner', 'last_backup_at' => now()->subHours(5),
        'inventory' => ['scanned_at' => 1, 'complete' => true, 'listeners' => [], 'services' => [$svc('docker:a', 'shop', 'running', 'nginx:1'), $svc('docker:b', 'shop', 'running', 'nginx:1'), $svc('docker:c', 'worker', 'exited')]]]);
    Machine::query()->forceCreate([...$base, 'id' => 202, 'name' => 'b', 'provider' => 'Vultr', 'last_backup_at' => now()->subDays(2)]);
    Machine::query()->forceCreate([...$base, 'id' => 203, 'name' => 'c', 'provider' => 'Vultr']);
    foreach ([120, 120] as $i => $interval) {
        $workspace->monitors()->create(['name' => "m{$i}", 'type' => 'http', 'url' => 'https://x.example.com/', 'interval_seconds' => $interval, 'timeout_seconds' => 10]);
    }
    DB::table('workspace_invitations')->insert(['workspace_id' => $workspace->id, 'email' => 'new@example.com', 'role' => 'member', 'token' => str_repeat('a', 64), 'invited_by' => $owner->id, 'expires_at' => now()->addDays(7), 'created_at' => now(), 'updated_at' => now()]);

    home_probe_dump('workspace-home-setup', home_probe_props($this->actingAs($owner)->get('https://'.$workspace->host().'/acme/setup'), ['guide', 'hidden', 'results', 'discordUrl']));

    $workspace->forceFill(['onboarded_at' => null, 'welcome' => ['segment' => 'agency', 'servers' => '2-5', 'team' => true, 'control' => true]])->save();
    home_probe_dump('workspace-home-welcome', home_probe_props($this->actingAs($owner)->withHeader('CF-IPCountry', 'DE')->get('https://'.$workspace->host().'/acme/welcome?currency=usd'),
        ['answers', 'presets', 'recommended', 'plans', 'currency', 'trialDays', 'cardRequired', 'cardTrialDays', 'cardVerifyUrl', 'canConnect', 'apiUrl', 'choosePlan']));
});
