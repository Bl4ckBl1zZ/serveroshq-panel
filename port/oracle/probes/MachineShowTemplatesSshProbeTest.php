<?php
/*
 * Oracle probe for the machine page's templates (ServiceTemplateCatalog) and Access tab (SshAccess::view).
 *   port/oracle/run.sh vendor/bin/pest port/oracle/probes/MachineShowTemplatesSshProbeTest.php
 */

use App\Models\Activity;
use App\Models\Machine;
use App\Models\MachineSshAccess;
use App\Models\User;
use App\Models\Workspace;
use App\Support\Machines\SshAccess;
use App\Support\ServiceTemplates\ServiceTemplateCatalog;

uses(Tests\TestCase::class, Illuminate\Foundation\Testing\RefreshDatabase::class);

function mst_dump(string $name, mixed $data): void
{
    @mkdir(__DIR__.'/out', 0777, true);
    file_put_contents(__DIR__."/out/{$name}.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
}

test('service template catalog', function () {
    config()->set('daemon.deploy_build_since', '0.30.0');
    $catalog = app(ServiceTemplateCatalog::class);
    $machine = Machine::factory()->create(['daemon_version' => 'v0.10.0']);
    $machine->forceFill(['facts' => ['interfaces' => [['name' => 'eth0', 'addresses' => ['10.0.0.2/24']], ['name' => 'docker0', 'addresses' => ['fe80::1/64', '172.18.0.1/16']]]]])->save();
    $new = Machine::factory()->create(['daemon_version' => '0.31.2']);
    mst_dump('templates-null', $catalog->toPageProps());
    mst_dump('templates-old-daemon', $catalog->toPageProps($machine->fresh()));
    mst_dump('templates-new-daemon', $catalog->toPageProps($new->fresh()));
    $searches = [];
    foreach (['post', 'redis', 'sql', 'a', 'Git', 'monitoring', 'zzz', ' n8n '] as $q) {
        $searches[$q] = $catalog->search($q, 7);
    }
    mst_dump('templates-search', $searches);
    $hosts = [];
    foreach ($catalog->all() as $slug => $t) {
        $hosts[$slug] = [$t->controlsHost(), $t->healthRetries, $t->dockerfile !== null];
    }
    mst_dump('templates-controls-host', $hosts);
});

test('ssh access view', function () {
    $this->travelTo(Carbon\CarbonImmutable::parse('2026-12-03T10:00:00Z'));
    $workspace = Workspace::factory()->create(['name' => 'Acme']);
    $workspace->owner->forceFill(['name' => 'Olive Owner', 'email' => 'olive@acme.dev'])->save();
    $machine = Machine::factory()->for($workspace)->create(['name' => 'web-1', 'ip_address' => '203.0.113.20']);
    $machine->forceFill([
        'uid' => 'b0b0b0b0-0000-4000-8000-000000000001',
        'last_seen_at' => now(),
        'facts' => ['hostname' => 'web-1', 'security' => [
            'ssh' => ['ports' => [2222, 22], 'permit_root_login' => 'Prohibit-Password', 'password_authentication' => false, 'kbd_interactive_authentication' => true, 'use_pam' => true, 'source' => 'sshd -T'],
            'logins' => ['window_secs' => 86400, 'failed' => 132, 'sources' => 41, 'root' => 98, 'accepted_password' => 0],
        ]],
    ])->save();
    $member = User::factory()->create(['name' => 'Maya Patel', 'email' => 'maya@acme.dev']);
    $workspace->members()->attach($member, ['role' => 'member']);
    $admin = User::factory()->create(['name' => 'Ada Admin', 'email' => 'ada@acme.dev']);
    $workspace->members()->attach($admin, ['role' => 'admin']);

    $row = function (?User $user, string $key, array $columns = []) use ($machine) {
        $parsed = SshAccess::parseKey($key);
        $r = new MachineSshAccess;
        $r->forceFill([
            'workspace_id' => $machine->workspace_id, 'machine_id' => $machine->id, 'user_id' => $user?->id,
            'email' => $user->email ?? 'jordan@northstudio.dev', 'name' => $user->name ?? 'Jordan Lee', 'external' => $user === null,
            'login' => 'serveros', 'public_key' => $key, 'key_type' => $parsed['type'] ?? null, 'fingerprint' => $parsed['fingerprint'] ?? null,
            'key_comment' => $parsed['comment'] ?? null, 'state' => MachineSshAccess::ACTIVE, ...$columns,
        ])->save();

        return $r;
    };
    $maya = $row($member, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAID3ubrWIidC40h+ZxYSYIaudOGNpgpQmmMymSHis6Jzp maya@laptop', ['added_at' => now()->subHour()]);
    $sam = $row(null, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOa5UVLh9q5PqF8muKTP2DGKLJrZn2qznkNYi2utyZPM sam@laptop', ['expires_at' => now()->addDays(30), 'state' => MachineSshAccess::REQUESTED, 'requested_at' => now()->subMinutes(5), 'note' => 'deploys']);
    $row($workspace->owner, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAII0f60yGQh4H30UzqGNBIiq2z8VO+u8wAM/MJTfft7fj', ['state' => MachineSshAccess::REMOVED]);

    $this->travelTo(now()->subDays(10));
    Activity::record($workspace, 'machine.ssh_access.give', 'Old one', $machine, meta: ['access_id' => 999, 'login' => 'serveros']);
    $this->travelBack();
    $this->travelTo(Carbon\CarbonImmutable::parse('2026-12-03T10:00:00Z'));
    $this->actingAs($workspace->owner);
    Activity::record($workspace, 'machine.ssh_access.give', 'Maya Patel', $machine, meta: SshAccess::meta($maya));
    Activity::system($workspace->id, 'machine.ssh_access.end', 'Jordan Lee', $machine, ['access_id' => $sam->id, 'reason' => 'expired', 'external' => true, 'login' => 'serveros']);
    Activity::record($workspace, 'machine.ssh_access.request', 'Gone Person', $machine, meta: ['external' => true, 'count' => 2, 'error' => 'nope']);
    Activity::record($workspace, 'machine.other', 'x', $machine);

    mst_dump('ssh-view-owner', SshAccess::view($workspace, $machine->fresh(), $workspace->owner));
    mst_dump('ssh-view-member', SshAccess::view($workspace, $machine->fresh(), $member));
    mst_dump('ssh-view-null', SshAccess::view($workspace, $machine->fresh(), null));
    $machine->forceFill(['facts' => ['security' => []], 'ip_address' => ''])->save();
    mst_dump('ssh-view-bare', SshAccess::view($workspace, $machine->fresh(), $admin));

    $keys = [];
    foreach ([
        'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOa5UVLh9q5PqF8muKTP2DGKLJrZn2qznkNYi2utyZPM sam@laptop',
        "  ssh-ed25519   AAAAC3NzaC1lZDI1NTE5AAAAII0f60yGQh4H30UzqGNBIiq2z8VO+u8wAM/MJTfft7fj  my  long\tcomment é  ",
        'ssh-ed25519 notbase64!!', 'ssh-dss AAAAB3NzaC1kc3MAAACBAP', 'ssh-rsa AAAAC3NzaC1lZDI1NTE5AAAAID3ubrWIidC40h+ZxYSYIaudOGNpgpQmmMymSHis6Jzp',
        "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA", 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOa5UVLh9q5PqF8muKTP2DGKLJrZn2qznkNYi2utyZPM=',
    ] as $k) {
        $keys[] = [$k, SshAccess::parseKey($k)];
    }
    mst_dump('ssh-parse-key', $keys);
});
