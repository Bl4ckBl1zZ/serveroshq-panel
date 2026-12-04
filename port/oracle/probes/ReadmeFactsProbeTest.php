<?php
/*
 * Oracle probe for the machine readme (fork: readme port). Writes
 * port/oracle/probes/out/readme-*.json:
 *   port/oracle/run.sh vendor/bin/pest port/oracle/probes/ReadmeFactsProbeTest.php
 */

use App\Models\Backup;
use App\Models\BackupDestination;
use App\Models\DaemonJob;
use App\Models\Machine;
use App\Models\MachineVulnerability;
use App\Models\ProjectMachine;
use App\Models\Vulnerability;
use App\Models\Workspace;
use App\Support\Machines\Readme\MachineReadmes;
use App\Support\Machines\Readme\ReadmeFacts;
use App\Support\Machines\Readme\ReadmeMarkdown;
use App\Support\Machines\Readme\ReadmeWords;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Str;

uses(Tests\TestCase::class, Illuminate\Foundation\Testing\RefreshDatabase::class);

const PROBE_README_COMMIT = '0123456789abcdef0123456789abcdef01234567';

function readme_probe_dump(string $name, mixed $data): void
{
    @mkdir(__DIR__.'/out', 0777, true);
    file_put_contents(__DIR__."/out/{$name}.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
}

function readme_probe_machine(): array
{
    $workspace = Workspace::factory()->create(['slug' => 'northwind', 'name' => 'Northwind']);
    $destination = BackupDestination::query()->forceCreate(['workspace_id' => $workspace->id, 'name' => 'Storage Box', 'type' => 's3', 'status' => 'ok']);
    $db = Machine::factory()->for($workspace)->create(['name' => 'db-1', 'provider' => 'DigitalOcean']);
    $db->forceFill(['backup_schedule' => 'daily', 'backup_destination_id' => $destination->id])->save();

    $web = Machine::factory()->for($workspace)->create(['name' => 'web-1', 'provider' => 'Hetzner', 'ip_address' => '203.0.113.20']);
    $web->forceFill([
        'uid' => (string) Str::uuid(),
        'region' => 'fsn1',
        'tier' => 'CX32',
        'last_seen_at' => now(),
        'cpu_percent' => 12,
        'memory_used_mb' => 2048,
        'backup_schedule' => 'daily',
        'backup_destination_id' => $destination->id,
        'security_updates_count' => 3,
        'updates_count' => 3,
        'os_release' => ['id' => 'ubuntu', 'version_id' => '24.04', 'pretty_name' => 'Ubuntu 24.04.1 LTS'],
        'facts' => [
            'os' => 'Ubuntu', 'os_version' => '24.04.1 LTS', 'cpu_cores' => 4, 'memory_bytes' => 8 * 1024 ** 3,
            'hostname' => 'web-1', 'boot_ts' => now()->subDays(41)->getTimestamp(),
            'hosting' => ['provider' => 'Hetzner', 'region' => 'fsn1', 'instance_type' => 'CX32'],
            'disks' => [
                ['mount' => '/', 'device' => '/dev/sda1', 'fs_type' => 'ext4', 'total_bytes' => 160 * 1024 ** 3],
                ['mount' => '/mnt/uploads', 'device' => '/dev/sdb', 'fs_type' => 'ext4', 'total_bytes' => 100 * 1024 ** 3],
            ],
            'security' => ['ssh' => ['ports' => [22], 'permit_root_login' => 'prohibit-password', 'password_authentication' => false, 'kbd_interactive_authentication' => false, 'use_pam' => true], 'auto_updates' => true],
        ],
        'disks' => [
            ['mount' => '/', 'used' => 40 * 1024 ** 3, 'total' => 160 * 1024 ** 3],
            ['mount' => '/mnt/uploads', 'used' => 18 * 1024 ** 3, 'total' => 100 * 1024 ** 3],
        ],
        'app_settings' => ['shop' => ['deploy_on_push' => true, 'push_branch' => 'main']],
        'inventory' => [
            'scanned_at' => now()->getTimestamp(), 'complete' => true,
            'services' => [
                ['key' => 'systemd:nginx.service', 'name' => 'nginx', 'kind' => 'proxy', 'manager' => 'systemd', 'status' => 'running', 'ports' => [80, 443], 'confidence' => 95, 'details' => ['managed' => 'true']],
                ['key' => 'docker:aaa111', 'name' => 'serveros-shop-'.substr(PROBE_README_COMMIT, 0, 12), 'kind' => 'container', 'manager' => 'docker', 'status' => 'running', 'ports' => [3000], 'confidence' => 95,
                    'details' => ['managed' => 'true', 'image' => 'serveros/shop:0123456', 'mounts' => '/mnt/uploads:/app/public/uploads']],
                ['key' => 'docker:bbb222', 'name' => 'serveros-redis-redis-1', 'kind' => 'container', 'manager' => 'docker', 'status' => 'running', 'ports' => [6379], 'confidence' => 95,
                    'details' => ['managed' => 'true', 'image' => 'redis:7-alpine', 'compose_project' => 'serveros-redis', 'backup' => 'none']],
                ['key' => 'systemd:fail2ban.service', 'name' => 'fail2ban', 'kind' => 'other', 'manager' => 'systemd', 'status' => 'running', 'ports' => [], 'confidence' => 95, 'details' => []],
            ],
            'listeners' => [
                ['proto' => 'tcp', 'address' => '0.0.0.0', 'port' => 22, 'pid' => 1, 'exe' => '/usr/sbin/sshd', 'user' => 'root'],
                ['proto' => 'tcp', 'address' => '0.0.0.0', 'port' => 80, 'pid' => 2, 'exe' => '/usr/sbin/nginx', 'user' => 'root'],
                ['proto' => 'tcp', 'address' => '0.0.0.0', 'port' => 443, 'pid' => 2, 'exe' => '/usr/sbin/nginx', 'user' => 'root'],
            ],
            'firewall' => ['backend' => 'ufw', 'installed' => true, 'active' => true, 'default_incoming' => 'deny', 'ports' => [
                ['port' => 22, 'proto' => 'tcp', 'exposure' => 'open'], ['port' => 80, 'proto' => 'tcp', 'exposure' => 'open'], ['port' => 443, 'proto' => 'tcp', 'exposure' => 'open'],
            ], 'rules' => []],
            'certificates' => [
                ['path' => '/etc/letsencrypt/live/shop.northwind.dev/cert.pem', 'subject' => 'CN=shop.northwind.dev', 'issuer' => 'R11', 'not_after' => now()->addDays(62)->getTimestamp(), 'names' => ['shop.northwind.dev'], 'renewal' => 'certbot'],
            ],
            'unknown' => [], 'warnings' => [],
        ],
        'inventory_scanned_at' => now(),
    ])->save();

    DaemonJob::query()->create([
        'id' => (string) Str::uuid(), 'machine_id' => $web->id, 'user_id' => $workspace->owner_id, 'kind' => 'deploy', 'service' => 'shop', 'state' => 'succeeded',
        'command' => ['job' => ['type' => 'deploy', 'service' => 'shop', 'repo' => 'https://github.com/northwind/shop', 'commit' => PROBE_README_COMMIT, 'domains' => ['shop.northwind.dev'], 'port' => 3000]],
        'result' => [],
    ]);

    $project = $workspace->projects()->create(['name' => 'Shop']);
    $environment = $project->production();
    $app = $project->nodes()->create(['machine_id' => $web->id, 'environment_id' => $environment->id, 'name' => 'shop', 'kind' => 'app']);
    $cache = $project->nodes()->create(['machine_id' => $web->id, 'environment_id' => $environment->id, 'name' => 'redis', 'kind' => 'cache', 'template' => 'redis']);
    $database = $project->nodes()->create(['machine_id' => $db->id, 'environment_id' => $environment->id, 'name' => 'postgres', 'kind' => 'database', 'template' => 'postgres']);
    $project->links()->create(['app_node_id' => $app->id, 'resource_node_id' => $cache->id])->forceFill(['state' => 'applied'])->save();
    $project->links()->create(['app_node_id' => $app->id, 'resource_node_id' => $database->id])->forceFill(['state' => 'applied'])->save();
    foreach ([$web, $db] as $i => $member) {
        ProjectMachine::query()->forceCreate(['project_id' => $project->id, 'machine_id' => $member->id, 'host' => $i + 2, 'listen_port' => 51820, 'public_key' => base64_encode(random_bytes(32)), 'state' => 'up']);
    }

    Backup::query()->forceCreate(['machine_id' => $web->id, 'backup_destination_id' => $destination->id, 'service' => 'docker:aaa111', 'service_name' => 'serveros-shop-'.substr(PROBE_README_COMMIT, 0, 12),
        'trigger' => 'scheduled', 'state' => 'succeeded', 'bytes' => 2048, 'finished_at' => now()->subHours(9)]);

    $openssl = Vulnerability::query()->create(['cve' => 'CVE-2026-1', 'severity' => 'critical', 'exploited' => true]);
    $openssl2 = Vulnerability::query()->create(['cve' => 'CVE-2026-2', 'severity' => 'critical']);
    foreach ([$openssl, $openssl2] as $v) {
        MachineVulnerability::query()->create(['machine_id' => $web->id, 'vulnerability_id' => $v->id, 'source' => 'openssl', 'packages' => ['openssl'], 'fixed_by' => '3.0.13-0ubuntu3.5', 'detected_at' => now()]);
    }

    return [$workspace, $web->fresh(), $db];
}

test('readme facts, hash, panel words, markdown and page prop', function () {
    $this->travelTo(Carbon\CarbonImmutable::parse('2026-12-03T10:00:00Z'));
    Queue::fake();
    [$workspace, $web] = readme_probe_machine();
    $facts = app(ReadmeFacts::class)->build($web);
    $words = ReadmeWords::panel($facts);
    readme_probe_dump('readme-facts', [
        'facts' => $facts,
        'hash' => ReadmeWords::hash($facts),
        'panel' => $words,
        'markdown' => ReadmeMarkdown::render($facts, $words, null),
        'markdownAt' => ReadmeMarkdown::render($facts, $words, now()->subMinutes(5)),
    ]);
    $page = $this->actingAs($workspace->owner)->get($workspace->url("/machines/{$web->id}/readme"))->viewData('page');
    readme_probe_dump('readme-page', $page['props']['readme']);
    $page = $this->actingAs($workspace->owner)->get($workspace->url("/machines/{$web->id}/readme"))->viewData('page');
    readme_probe_dump('readme-page-again', $page['props']['readme']);
    expect(true)->toBeTrue();
});

test('readme facts for a bare machine', function () {
    $this->travelTo(Carbon\CarbonImmutable::parse('2026-12-03T10:00:00Z'));
    $workspace = Workspace::factory()->create();
    $machine = Machine::factory()->for($workspace)->create(['name' => 'bare-1']);
    $machine->forceFill(['uid' => (string) Str::uuid(), 'last_seen_at' => now(), 'backup_schedule' => 'off', 'inventory' => [
        'scanned_at' => now()->getTimestamp(), 'complete' => true, 'listeners' => [],
        'services' => [['key' => 'systemd:redis-server.service', 'name' => 'redis-server', 'kind' => 'cache', 'manager' => 'systemd', 'status' => 'running', 'ports' => [6379], 'details' => []]],
    ]])->save();
    $facts = app(ReadmeFacts::class)->build($machine->fresh());
    $words = ReadmeWords::panel($facts);
    readme_probe_dump('readme-facts-bare', ['facts' => $facts, 'hash' => ReadmeWords::hash($facts), 'panel' => $words, 'markdown' => ReadmeMarkdown::render($facts, $words, null)]);
    expect(true)->toBeTrue();
});
