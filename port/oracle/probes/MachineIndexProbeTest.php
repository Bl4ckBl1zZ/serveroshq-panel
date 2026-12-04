<?php
/*
 * Oracle probe for the machines list (MachineController@index):
 *   port/oracle/run.sh vendor/bin/pest port/oracle/probes/MachineIndexProbeTest.php
 * Writes port/oracle/probes/out/machines-index.json; the seed is mirrored in
 * next/tests/Unit/Http/MachineIndexProps.test.ts.
 */

use App\Models\DaemonJob;
use App\Models\Machine;
use App\Models\Tag;
use App\Models\Workspace;
use App\Models\WorkspaceStatusPage;

uses(Tests\TestCase::class, Illuminate\Foundation\Testing\RefreshDatabase::class);

function machines_probe_dump(string $name, mixed $data): void
{
    @mkdir(__DIR__.'/out', 0777, true);
    file_put_contents(__DIR__."/out/{$name}.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
}

test('machines index props', function () {
    $this->travelTo(Carbon\CarbonImmutable::parse('2026-12-03T10:00:00Z'));
    $workspace = Workspace::factory()->create(['name' => 'Acme', 'slug' => 'acme']);
    $base = ['workspace_id' => $workspace->id, 'ip_address' => '198.51.100.1', 'provider' => 'Hetzner', 'environment' => 'production', 'services_count' => 3, 'memory_used_mb' => 2048, 'cpu_percent' => 12, 'last_backup_at' => now()->subDays(3)];

    $online = Machine::query()->forceCreate([...$base, 'id' => 101, 'name' => 'app-01', 'uid' => 'uid-101', 'last_seen_at' => now()->subSeconds(10),
        'daemon_version' => '1.4.0', 'region' => 'fsn1', 'tier' => 'cx22', 'provider_manual' => true,
        'service_labels' => ['app:shop' => 'Shop'], 'hidden_services' => ['systemd:cron.service'], 'service_icons' => ['systemd:nginx.service' => 'service-icons/101/nginx.png'],
        'disks' => [
            ['mount' => '/', 'used' => 30000000000, 'total' => 100000000000],
            ['mount' => '/var/lib/docker', 'used' => 30000000000, 'total' => 100000000000],
            ['mount' => '/data', 'used' => 900000000000, 'total' => 1000000000000],
            ['mount' => '/mnt/nfs', 'used' => 5000000000, 'total' => 9000000000],
            ['mount' => '/boot/efi', 'used' => 5000000, 'total' => 2000000000],
            ['mount' => '/tank/a', 'used' => 2000000000, 'total' => 12000000000],
            ['mount' => '/tank/b', 'used' => 3000000000, 'total' => 13000000000],
        ],
        'facts' => ['os' => 'Ubuntu', 'os_version' => '24.04', 'kernel' => '6.8.0', 'cpu_cores' => 4, 'memory_bytes' => 8589934592, 'hostname' => 'app-01', 'disks' => [
            ['mount' => '/', 'device' => '/dev/sda1', 'fs_type' => 'ext4', 'total_bytes' => 100000000000],
            ['mount' => '/var/lib/docker', 'device' => '/dev/sda1', 'fs_type' => 'ext4', 'total_bytes' => 100000000000],
            ['mount' => '/data', 'device' => '/dev/sdb', 'fs_type' => 'xfs', 'total_bytes' => 1000000000000],
            ['mount' => '/mnt/nfs', 'device' => 'srv:/x', 'fs_type' => 'nfs', 'total_bytes' => 9000000000],
            ['mount' => '/tank/a', 'device' => 'tank/a', 'fs_type' => 'zfs', 'total_bytes' => 12000000000],
            ['mount' => '/tank/b', 'device' => 'tank/b', 'fs_type' => 'zfs', 'total_bytes' => 13000000000],
            ['mount' => '/srv/huge', 'device' => 'fuse', 'fs_type' => 'fuse.sshfs', 'total_bytes' => 18446744073709551615],
        ]],
        'inventory' => [
            'scanned_at' => 1764000000, 'complete' => true,
            'services' => [
                ['key' => 'systemd:nginx.service', 'name' => 'nginx.service', 'kind' => 'web', 'manager' => 'systemd', 'status' => 'running', 'ports' => [80, 443], 'confidence' => 90, 'exec' => '/usr/sbin/nginx'],
                ['key' => 'systemd:cron.service', 'name' => 'cron.service', 'kind' => 'other', 'manager' => 'systemd', 'status' => 'failed', 'ports' => [], 'confidence' => 50],
                ['key' => 'docker:aaa', 'name' => '/serveros-shop-abcdef123456', 'kind' => 'app', 'manager' => 'docker', 'status' => 'running', 'ports' => ['8080' => 8080], 'confidence' => 99],
                ['key' => 'docker:bbb', 'name' => '/serveros-shop-abcdef123456-c2', 'kind' => 'app', 'manager' => 'docker', 'status' => 'running', 'ports' => [8081], 'confidence' => 99],
                ['key' => 'docker:ccc', 'name' => '/serveros-shop-0000000000aa', 'kind' => 'app', 'manager' => 'docker', 'status' => 'exited', 'ports' => [], 'confidence' => 99],
                ['key' => 'docker:ddd', 'name' => '/1a2b3c4d-1111-2222-3333-444455556666', 'kind' => 'game_server', 'manager' => 'docker', 'status' => 'running', 'confidence' => 70, 'details' => ['image' => 'ghcr.io/pterodactyl/yolks:java_17']],
                ['key' => 'docker:eee', 'name' => '/db', 'kind' => 'database', 'manager' => 'docker', 'status' => 'running', 'ports' => 'x', 'confidence' => 70, 'details' => ['image' => 'mysql:8.0@sha256:0123abcd', 'mounts' => '/var/lib/pterodactyl/volumes/x', 'warning' => 'old']],
            ],
            'listeners' => [
                ['proto' => 'tcp', 'address' => '0.0.0.0', 'port' => 22, 'pid' => 1, 'exe' => '/usr/sbin/sshd'],
                ['proto' => 'tcp6', 'address' => '::', 'port' => 6379, 'pid' => 2, 'exe' => '/usr/bin/redis-server'],
                ['proto' => 'tcp', 'address' => '0.0.0.0', 'port' => 8080, 'pid' => 3, 'exe' => '/usr/bin/docker-proxy'],
                ['proto' => 'tcp', 'address' => '127.0.0.1', 'port' => 5432, 'pid' => 4, 'exe' => '/usr/lib/postgresql/16/bin/postgres'],
            ],
            'unknown' => [], 'warnings' => ['docker socket unreachable'],
            'firewall' => ['backend' => 'ufw', 'installed' => true, 'active' => true, 'ports' => [
                ['port' => 22, 'proto' => 'tcp', 'exposure' => 'open'],
                ['port' => 8080, 'proto' => 'tcp', 'exposure' => 'blocked'],
            ]],
            'scheduled' => [['source' => 'crontab', 'schedule' => '0 3 * * *', 'command' => 'backup.sh']],
        ],
    ]);
    DaemonJob::query()->forceCreate(['id' => '00000000-0000-0000-0000-000000000001', 'machine_id' => 101, 'kind' => 'deploy', 'service' => 'shop', 'state' => 'succeeded',
        'command' => ['job' => ['repo' => 'https://github.com/acme/shop', 'commit' => 'abcdef1234567890abcdef']], 'created_at' => now()->subHour(), 'updated_at' => now()->subHour()]);
    DaemonJob::query()->forceCreate(['id' => '00000000-0000-0000-0000-000000000002', 'machine_id' => 101, 'kind' => 'package_updates', 'state' => 'succeeded',
        'result' => ['security' => ['openssl 3.0.13 security', 'libc6 2.39'], 'upgradable' => ['a', 'b', 'c']], 'created_at' => now()->subMinutes(5), 'updated_at' => now()->subMinutes(5)]);

    Machine::query()->forceCreate([...$base, 'id' => 102, 'name' => 'app-02', 'uid' => 'uid-102', 'last_seen_at' => now()->subSeconds(45), 'memory_used_mb' => 1536000, 'disk_percent' => 47]);
    Machine::query()->forceCreate([...$base, 'id' => 103, 'name' => 'app-03', 'uid' => 'uid-103', 'environment' => 'development', 'memory_used_mb' => null]);
    Machine::query()->forceCreate([...$base, 'id' => 104, 'name' => 'app-04', 'uid' => 'uid-104', 'last_seen_at' => now()->subMinutes(10), 'disconnected_at' => now()->subMinutes(9)]);
    Machine::query()->forceCreate([...$base, 'id' => 105, 'name' => 'Demo', 'last_backup_at' => null, 'memory_used_mb' => 256,
        'maintenance_until' => now()->addHours(2), 'maintenance_reason' => 'Kernel update', 'maintenance_public' => true]);
    Machine::query()->forceCreate([...$base, 'id' => 106, 'name' => 'agent', 'hosted_by' => 'agents']);
    Machine::query()->forceCreate([...$base, 'id' => 107, 'name' => 'app-07', 'uid' => 'uid-107', 'last_seen_at' => now()->subSeconds(5), 'inventory' => ['services' => []]]);
    DaemonJob::query()->forceCreate(['id' => '00000000-0000-0000-0000-000000000003', 'machine_id' => 107, 'kind' => 'package_updates', 'state' => 'running', 'created_at' => now()->subMinutes(1), 'updated_at' => now()->subMinutes(1)]);

    $infra = Tag::query()->forceCreate(['id' => 201, 'workspace_id' => $workspace->id, 'name' => 'team:infra', 'key' => 'team:infra', 'color' => 'blue', 'description' => 'Infra team']);
    $prod = Tag::query()->forceCreate(['id' => 202, 'workspace_id' => $workspace->id, 'name' => 'Prod', 'key' => 'prod', 'color' => 'red']);
    $online->tags()->attach([$prod->id, $infra->id]);
    WorkspaceStatusPage::query()->forceCreate(['workspace_id' => $workspace->id, 'slug' => 'acme-status', 'enabled' => true]);

    $props = $this->actingAs($workspace->owner)->get($workspace->url('machines'))->assertOk()->viewData('page')['props'];
    machines_probe_dump('machines-index', ['workspace' => $props['workspace'], 'machines' => $props['machines'], 'tags' => $props['tags'], 'fleetStatus' => $props['fleetStatus']]);
});
