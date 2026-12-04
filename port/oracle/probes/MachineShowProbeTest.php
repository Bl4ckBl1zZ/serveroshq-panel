<?php
/*
 * Oracle probe for the machine page (MachineController@show, DaemonJobController@show):
 *   port/oracle/run.sh vendor/bin/pest port/oracle/probes/MachineShowProbeTest.php
 * Writes port/oracle/probes/out/machine-show*.json; the seed is mirrored in
 * next/tests/Feature/MachineShowProps.test.ts.
 */

use App\Models\Backup;
use App\Models\BackupDestination;
use App\Models\DaemonJob;
use App\Models\Machine;
use App\Models\MachinePackageUpdate;
use App\Models\MachineSample;
use App\Models\MaintenanceWindow;
use App\Models\Monitor;
use App\Models\ProjectNode;
use App\Models\ServiceGroup;
use App\Models\Workspace;

uses(Tests\TestCase::class, Illuminate\Foundation\Testing\RefreshDatabase::class);

function machine_show_probe_dump(string $name, mixed $data): void
{
    @mkdir(__DIR__.'/out', 0777, true);
    file_put_contents(__DIR__."/out/{$name}.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
}

function machine_show_seed(): array
{
    $workspace = Workspace::factory()->create(['name' => 'Acme', 'slug' => 'acme']);
    $workspace->owner->forceFill(['name' => 'Olive Owner', 'email' => 'olive@acme.dev'])->save();
    $destination = BackupDestination::query()->forceCreate(['workspace_id' => $workspace->id, 'name' => 'Storage Box', 'type' => 's3', 'status' => 'ok']);
    $machine = Machine::query()->forceCreate([
        'id' => 201, 'workspace_id' => $workspace->id, 'name' => 'web-1', 'ip_address' => '203.0.113.20', 'provider' => 'Hetzner',
        'environment' => 'production', 'services_count' => 4, 'memory_used_mb' => 7900, 'cpu_percent' => 41, 'last_backup_at' => now()->subDays(3),
        'uid' => 'uid-201', 'last_seen_at' => now()->subSeconds(20), 'daemon_version' => '0.1.0',
        'telemetry_ts' => now()->subSeconds(25)->getTimestamp(), 'load_1' => 0.5, 'load_5' => 0.75, 'load_15' => 1.25, 'processes' => 210,
        'net_rx_rate' => 1200, 'net_tx_rate' => 3400, 'disk_percent' => 91,
        'updates_count' => 2, 'security_updates_count' => 1, 'updates_checked_at' => now()->subHours(2), 'reboot_required' => true,
        'backup_schedule' => 'daily', 'backup_destination_id' => $destination->id,
        'service_labels' => ['app:shop' => 'Shop'],
        'service_stats' => ['docker:aaa' => ['cpu' => 3.5, 'memUsed' => 1000, 'pids' => 12, 'netRx' => 10, 'netTx' => 20]],
        'alert_state' => ['services' => ['looping' => ['docker:aaa' => 1764700000], 'down' => ['systemd:nginx.service' => 1764750000]]],
        'disks' => [['mount' => '/', 'used' => 91000000000, 'total' => 100000000000]],
        'facts' => [
            'hostname' => 'web-1', 'memory_bytes' => 8589934592, 'docker_version' => '27.0.1',
            'interfaces' => [['name' => 'docker0', 'addresses' => ['172.17.0.1/16']], ['name' => 'eth0', 'addresses' => ['203.0.113.20/24']]],
            'disks' => [['mount' => '/', 'device' => '/dev/sda1', 'fs_type' => 'ext4', 'total_bytes' => 100000000000]],
            'security' => [
                'ssh' => ['ports' => [2222], 'permit_root_login' => 'no', 'password_authentication' => false, 'kbd_interactive_authentication' => true, 'use_pam' => true],
                'logins' => ['window_secs' => 7200, 'failed' => 5, 'sources' => 2, 'root' => 1, 'accepted_password' => 0],
            ],
        ],
        'inventory' => [
            'scanned_at' => 1764700000, 'complete' => true,
            'services' => [
                ['key' => 'systemd:nginx.service', 'name' => 'nginx', 'kind' => 'proxy', 'manager' => 'systemd', 'status' => 'running', 'ports' => [80, 443], 'confidence' => 95, 'details' => ['managed' => 'true'], 'working_dir' => '/etc/nginx'],
                ['key' => 'docker:aaa', 'name' => '/serveros-shop-abcdef123456', 'kind' => 'app', 'manager' => 'docker', 'status' => 'running', 'ports' => [3000], 'confidence' => 99, 'details' => ['managed' => 'true']],
                ['key' => 'docker:bbb', 'name' => 'serveros-pg-postgres-1', 'kind' => 'database', 'manager' => 'docker', 'status' => 'running', 'ports' => [5432], 'confidence' => 95,
                    'working_dir' => '/var/lib/serveros/jobs/pg', 'origin' => 'created',
                    'details' => ['managed' => 'true', 'image' => 'postgres:17', 'mounts' => '/srv/pg/data:/var/lib/postgresql/data, /etc/ssl:/certs']],
                ['key' => 'docker:ccc', 'name' => 'Docs', 'kind' => 'app', 'manager' => 'docker', 'status' => 'running', 'ports' => [], 'confidence' => 95,
                    'working_dir' => '/opt/docs/', 'data_dir' => '/srv/docs', 'details' => ['managed' => 'true', 'needs_repair' => 'wings', 'mounts' => '/srv/docs/uploads:/app/uploads']],
                ['key' => 'docker:ddd', 'name' => 'dokploy.1.abc', 'kind' => 'app', 'manager' => 'docker', 'status' => 'running', 'ports' => [], 'confidence' => 95],
            ],
            'listeners' => [
                ['proto' => 'tcp', 'address' => '0.0.0.0', 'port' => 22, 'exe' => '/usr/sbin/sshd'],
                ['proto' => 'tcp6', 'address' => '::', 'port' => 443, 'exe' => '/usr/sbin/nginx'],
                ['proto' => 'tcp', 'address' => '0.0.0.0', 'port' => 80, 'exe' => '/usr/sbin/nginx'],
                ['proto' => 'tcp', 'address' => '0.0.0.0', 'port' => 5432, 'exe' => '/usr/bin/docker-proxy', 'cmdline' => 'docker-proxy -container-port 5432'],
                ['proto' => 'tcp', 'address' => '127.0.0.1', 'port' => 6379, 'exe' => '/usr/bin/redis-server'],
                ['proto' => 'tcp', 'address' => '172.17.0.1', 'port' => 9000, 'exe' => '/usr/bin/thing'],
                ['proto' => 'tcp', 'address' => '[::ffff:198.51.100.4]', 'port' => 3306, 'exe' => '/usr/sbin/mysqld'],
            ],
            'firewall' => ['backend' => 'ufw', 'installed' => true, 'active' => true, 'default_incoming' => 'deny',
                'ports' => [['port' => 22, 'proto' => 'tcp', 'exposure' => 'open'], ['port' => 5432, 'proto' => 'tcp', 'exposure' => 'docker', 'because' => 'published by docker']],
                'rules' => [['verdict' => 'allow', 'ports' => [['start' => 22]], 'proto' => 'tcp', 'text' => '22/tcp ALLOW'], ['verdict' => 'deny', 'ports' => [['start' => 8000, 'end' => 8100]], 'source' => '10.0.0.0/8', 'ipv6' => true, 'managed' => true, 'text' => 'x'], 'junk'],
                'unreadable' => 1, 'notes' => ['one note', 5]],
            'scheduled' => [
                ['command' => '/usr/bin/certbot renew', 'schedule' => '0 */12 * * *', 'user' => 'root', 'source' => '/etc/cron.d/certbot'],
                ['command' => 'docker exec serveros-pg-postgres-1 vacuumdb', 'schedule' => '30 3 * * 1-5', 'source' => 'crontab'],
                ['command' => 'cd /opt/docs && ./backup.sh', 'schedule' => '@daily', 'source' => 'crontab'],
                ['command' => 'logrotate.service', 'schedule' => 'OnCalendar=*-*-* 00:00:00', 'source' => 'systemd-timer', 'unit' => 'logrotate.timer', 'description' => 'Rotate logs', 'next_run' => '2026-12-04T00:00:00Z', 'last_run' => '2026-12-03 00:00:00'],
                ['command' => 'apt-daily.service', 'schedule' => 'Mon..Fri *-*-* 6,18:00', 'source' => 'systemd-timer', 'unit' => 'apt-daily.timer'],
                ['command' => 'fstrim.service', 'schedule' => 'OnBootSec=15min;OnUnitActiveSec=1w', 'source' => 'systemd-timer'],
                ['command' => '/usr/bin/serverosd tick', 'schedule' => '*/5 * * * *', 'source' => 'crontab'],
                ['command' => 'weird', 'schedule' => '5 4 1 * 2', 'source' => 'crontab'],
                ['command' => 'monthly', 'schedule' => '15 2 22 * *', 'source' => 'crontab'],
            ],
            'unknown' => [], 'warnings' => [],
        ],
    ]);

    DaemonJob::query()->create(['id' => '00000000-0000-4000-8000-000000000001', 'machine_id' => 201, 'created_at' => now()->addSeconds(0), 'updated_at' => now()->addSeconds(0), 'kind' => 'deploy', 'service' => 'shop', 'state' => 'succeeded',
        'command' => ['job' => ['type' => 'deploy', 'service' => 'shop', 'repo' => 'https://github.com/acme/shop', 'commit' => 'abcdef1234567890', 'port' => 3000]], 'result' => ['commit' => 'abcdef123456'], 'log' => ['built']]);
    DaemonJob::query()->create(['id' => '00000000-0000-4000-8000-000000000002', 'machine_id' => 201, 'created_at' => now()->addSeconds(1), 'updated_at' => now()->addSeconds(1), 'kind' => 'deploy', 'service' => 'shop', 'state' => 'failed', 'phase' => 'health',
        'command' => ['job' => ['build' => ['method' => 'dockerfile'], 'health' => ['path' => '/up', 'expected_status' => 204]]],
        'error' => ['phase' => 'health', 'message' => 'health check failed', 'output_tail' => ['GET /up returned HTTP 404']], 'log' => ['starting', 'waiting']]);
    DaemonJob::query()->create(['id' => '00000000-0000-4000-8000-000000000003', 'machine_id' => 201, 'created_at' => now()->addSeconds(2), 'updated_at' => now()->addSeconds(2), 'kind' => 'package_install', 'state' => 'failed',
        'error' => ['message' => 'E: Could not get lock /var/lib/dpkg/lock-frontend'], 'log' => ['Reading package lists...']]);
    DaemonJob::query()->create(['id' => '00000000-0000-4000-8000-000000000004', 'machine_id' => 201, 'created_at' => now()->addSeconds(3), 'updated_at' => now()->addSeconds(3), 'kind' => 'service_exec', 'service' => 'docker:aaa', 'state' => 'failed',
        'command' => ['job' => ['command' => 'env']], 'error' => ['message' => 'exit 1', 'output_tail' => ['SECRET=1']], 'log' => ['$ env', 'SECRET=1']]);
    DaemonJob::query()->create(['id' => '00000000-0000-4000-8000-000000000005', 'machine_id' => 201, 'created_at' => now()->addSeconds(4), 'updated_at' => now()->addSeconds(4), 'kind' => 'discover', 'state' => 'succeeded']);
    DaemonJob::query()->create(['id' => '00000000-0000-4000-8000-000000000006', 'machine_id' => 201, 'created_at' => now()->addSeconds(4), 'updated_at' => now()->addSeconds(4), 'kind' => 'file_list', 'state' => 'succeeded']);
    DaemonJob::query()->create(['id' => '00000000-0000-4000-8000-000000000007', 'machine_id' => 201, 'created_at' => now()->addSeconds(4), 'updated_at' => now()->addSeconds(4), 'kind' => 'release', 'service' => 'shop', 'state' => 'running', 'progress' => 40, 'held' => true]);

    foreach ([0, 60, 120] as $i => $ago) {
        MachineSample::query()->create(['machine_id' => 201, 'ts' => intdiv(now()->getTimestamp(), 60) * 60 - $ago, 'samples' => 6, 'cpu' => 10 + $i, 'cpu_max' => 20 + $i, 'mem_used' => 100, 'mem_max' => 200, 'disk_percent' => 40]);
    }
    MachinePackageUpdate::query()->create(['machine_id' => 201, 'name' => 'zlib', 'arch' => 'amd64', 'installed' => '1', 'candidate' => '2', 'security' => false]);
    MachinePackageUpdate::query()->create(['machine_id' => 201, 'name' => 'zlib', 'arch' => 'i386', 'installed' => '1', 'candidate' => '2', 'security' => true]);
    MachinePackageUpdate::query()->create(['machine_id' => 201, 'name' => 'curl', 'installed' => null, 'candidate' => '8', 'security' => false]);
    Backup::query()->forceCreate(['machine_id' => 201, 'backup_destination_id' => $destination->id, 'service' => 'docker:aaa', 'service_name' => 'shop', 'trigger' => 'scheduled', 'state' => 'succeeded', 'bytes' => 2048, 'finished_at' => now()->subHours(9)]);
    Backup::query()->forceCreate(['machine_id' => 201, 'service' => 'docker:bbb', 'service_name' => 'pg', 'trigger' => 'manual', 'state' => 'failed', 'error' => 'disk full.']);
    $window = new MaintenanceWindow;
    $window->forceFill(['workspace_id' => $workspace->id, 'machine_id' => 201, 'created_by' => $workspace->owner_id, 'state' => 'scheduled', 'reason' => 'Kernel update',
        'starts_at' => now()->addDay(), 'ends_at' => now()->addDay()->addHour()])->save();
    ServiceGroup::put($machine, new ServiceGroup, 'Web', ['systemd:nginx.service', 'docker:aaa']);
    $project = $workspace->projects()->create(['name' => 'Shop']);
    (new ProjectNode)->forceFill(['project_id' => $project->id, 'environment_id' => $project->production()->id, 'machine_id' => 201, 'name' => 'web', 'kind' => 'app'])->save();
    $workspace->forceFill(['dismissed_issues' => ['machine-201-memory' => null]])->save();

    return [$workspace, $machine];
}

test('machine show props', function () {
    $this->travelTo(Carbon\CarbonImmutable::parse('2026-12-03T10:00:00Z'));
    [$workspace, $machine] = machine_show_seed();
    $url = $workspace->url().'/machines/201';

    $props = $this->actingAs($workspace->owner)->get($url)->viewData('page')['props'];
    machine_show_probe_dump('machine-show', $props);

    $partial = $this->actingAs($workspace->owner)->get($url.'?range=7d', [
        'X-Inertia' => 'true', 'X-Inertia-Version' => (string) \Inertia\Inertia::getVersion(), 'X-Inertia-Partial-Component' => 'workspace/MachineShow', 'X-Inertia-Partial-Data' => 'history,range,consoleLock',
    ])->assertOk()->json('props');
    machine_show_probe_dump('machine-show-partial', $partial);

    machine_show_probe_dump('machine-show-job', $this->actingAs($workspace->owner)->getJson($url.'/jobs/00000000-0000-4000-8000-000000000002')->json());
});
