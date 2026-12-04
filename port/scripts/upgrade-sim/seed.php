<?php

/*
 * The Laravel side of the upgrade simulation (port/scripts/upgrade-sim.sh): fills a real
 * install's database, Redis cache and queue through the app's own models, actions and
 * helpers, and writes what the checks need later (ids, plain tokens, signed links) to a
 * JSON manifest.
 *
 *   php port/scripts/upgrade-sim/seed.php old  /sim/manifest.json   # under the old APP_KEY
 *   php port/scripts/upgrade-sim/seed.php new  /sim/manifest.json   # after the key rotation
 *   php port/scripts/upgrade-sim/seed.php jobs /sim/manifest.json   # queue leftovers, last
 */

require __DIR__.'/../../../vendor/autoload.php';
$app = require __DIR__.'/../../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

use App\Actions\Machines\CreateJoinCommand;
use App\Actions\Workspaces\CreateWorkspace;
use App\Jobs\ApplyMachinePolicy;
use App\Jobs\SendNtfy;
use App\Mail\StatusSubscribeConfirm;
use App\Models\BackupDestination;
use App\Models\DaemonJob;
use App\Models\Integration;
use App\Models\Machine;
use App\Models\McpToken;
use App\Models\Monitor;
use App\Models\StatusPage;
use App\Models\StatusSubscriber;
use App\Models\User;
use App\Models\Workspace;
use App\Models\WorkspaceCustomRole;
use App\Models\WorkspaceDomain;
use App\Models\WorkspaceInvitation;
use App\Models\WorkspaceStatusPage;
use App\Notifications\WorkspaceInvitationSent;
use App\Support\Domains\CustomDomains;
use App\Support\Mail\Unsubscribes;
use App\Support\Workflows\WorkflowSteps;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\URL;
use Illuminate\Support\Str;
use Laravel\Fortify\Actions\EnableTwoFactorAuthentication;

[$script, $phase, $manifestPath] = $argv + [null, 'new', '/sim/manifest.json'];
$manifest = is_file($manifestPath) ? json_decode((string) file_get_contents($manifestPath), true) : [];
$fake = 'http://127.0.0.1:'.(getenv('FAKE_PORT') ?: '3521');

function save(array $manifest, string $path): void
{
    file_put_contents($path, json_encode($manifest, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES)."\n");
}

function user(string $name, string $email, string $password): User
{
    return User::query()->forceCreate([
        'name' => $name,
        'email' => $email,
        'password' => $password, // the `hashed` cast: bcrypt with BCRYPT_ROUNDS
        'password_set_at' => now(),
        'email_verified_at' => now(),
    ]);
}

/** Fortify's own action, so the secret is encrypt(serialize($secret)) as in a real install. */
function twoFactor(User $user): array
{
    app(EnableTwoFactorAuthentication::class)($user, false);
    $user->refresh()->forceFill(['two_factor_confirmed_at' => now()])->save();

    return ['secret' => decrypt($user->two_factor_secret), 'recovery_codes' => json_decode(decrypt($user->two_factor_recovery_codes), true)];
}

if ($phase === 'old') {
    echo 'APP_KEY fingerprint '.substr(hash('sha256', (string) config('app.key')), 0, 8).', db '.config('database.default').' '.config('database.connections.pgsql.host')."\n";
    $owner = user('Olivia Owner', 'olivia@example.com', 'olivia-password-1');
    $workspace = app(CreateWorkspace::class)->create($owner, 'acme', 'Acme');
    $workspace->forceFill(['onboarded_at' => now()])->save();
    DB::table('install_identity')->where('id', 1)->update(['set_up_at' => now()]);

    // 2FA set up before the key rotation: the secret and codes are under the old key.
    $tess = user('Tess Totp', 'tess@example.com', 'tess-password-1');
    $workspace->members()->attach($tess, ['role' => 'member']);
    $tessTwoFactor = twoFactor($tess);

    // An integration with an encrypted:array token, pointed at the fake provider.
    $n8nToken = 'n8n-api-key-'.Str::random(32);
    $n8n = $workspace->integrations()->create([
        'provider' => 'n8n',
        'label' => 'n8n (old key)',
        'credentials' => ['url' => $fake.'/n8n', 'token' => $n8nToken],
        'fingerprint' => Integration::fingerprintOf('n8n', ['url' => $fake.'/n8n', 'token' => $n8nToken]),
        'meta' => ['instance' => $fake.'/n8n', 'workflows' => 0, 'active' => 0, 'webhooks' => 0],
        'status' => Integration::CONNECTED,
        'created_by' => $owner->id,
        'last_checked_at' => now(),
    ]);

    $backup = BackupDestination::query()->forceCreate([
        'workspace_id' => $workspace->id,
        'name' => 'Old bucket',
        'type' => 's3',
        'settings' => ['bucket' => 'acme-backups', 'region' => 'eu-central-1', 'key' => 'AKIAOLDKEY', 'secret' => 'old-secret-value'],
        'status' => 'ok',
    ]);

    // A workflow with an HTTP step: the graph cast encrypts rules.url and rules.body.
    $graph = WorkflowSteps::clean(['nodes' => [
        ['id' => 't', 'kind' => 'trigger', 'x' => 0, 'y' => 0, 'title' => '', 'description' => '', 'rules' => ['event' => 'manual']],
        ['id' => 'h', 'kind' => 'http', 'x' => 0, 'y' => 200, 'title' => '', 'description' => '', 'rules' => ['method' => 'POST', 'url' => $fake.'/hook?key=OLDSECRET', 'body' => '{"from":"old"}']],
    ], 'edges' => [['id' => 'e1', 'source' => 't', 'port' => 'out', 'target' => 'h']]]);
    $workflow = $workspace->workflows()->create(['name' => 'Old key flow', 'graph' => $graph, 'enabled' => true, 'run_as' => $owner->id, 'trigger' => 'manual']);

    $manifest['old'] = [
        'workspace' => ['id' => $workspace->id, 'slug' => $workspace->slug],
        'owner' => ['id' => $owner->id, 'email' => 'olivia@example.com', 'password' => 'olivia-password-1'],
        'tess' => ['id' => $tess->id, 'email' => 'tess@example.com', 'password' => 'tess-password-1', ...$tessTwoFactor],
        'n8n' => ['id' => $n8n->id, 'token' => $n8nToken],
        'backup' => ['id' => $backup->id, 'secret' => 'old-secret-value'],
        'workflow' => ['id' => $workflow->id, 'url' => $fake.'/hook?key=OLDSECRET'],
        'unsubscribe_url' => Unsubscribes::url('olivia@example.com', 'summary', $workspace->id),
    ];
    save($manifest, $manifestPath);
    echo "seeded the old-key data\n";
    exit(0);
}

if ($phase === 'new') {
    echo 'APP_KEY fingerprint '.substr(hash('sha256', (string) config('app.key')), 0, 8).', previous keys '.count((array) config('app.previous_keys'))."\n";
    $workspace = Workspace::query()->findOrFail($manifest['old']['workspace']['id']);
    $owner = User::query()->findOrFail($manifest['old']['owner']['id']);

    // The old-key values still read under the new key (APP_PREVIOUS_KEYS).
    $check = Integration::query()->findOrFail($manifest['old']['n8n']['id'])->credentials['token'] ?? null;
    if ($check !== $manifest['old']['n8n']['token']) {
        fwrite(STDERR, "PHP itself can't read the old-key integration token\n");
        exit(1);
    }

    $admin = user('Adam Admin', 'adam@example.com', 'adam-password-1');
    $workspace->members()->attach($admin, ['role' => 'admin']);
    $mia = user('Mia Member', 'mia@example.com', 'mia-password-1');
    $workspace->members()->attach($mia, ['role' => 'member']);
    $role = $workspace->customRoles()->create(['name' => 'Deployers', 'description' => 'Can deploy apps', 'permissions' => ['machines.view', 'apps.deploy']]);
    $cora = user('Cora Custom', 'cora@example.com', 'cora-password-1');
    $workspace->members()->attach($cora, ['role' => 'member', 'custom_role_id' => $role->id]);
    // Nina turns 2FA on through the routes later (php-http.ts), Pat registers a passkey.
    $nina = user('Nina Nine', 'nina@example.com', 'nina-password-1');
    $workspace->members()->attach($nina, ['role' => 'member']);
    $pat = user('Pat Passkey', 'pat@example.com', 'pat-password-1');
    $workspace->members()->attach($pat, ['role' => 'member']);
    $owner->socialAccounts()->create(['provider' => 'github', 'provider_id' => '424242', 'email' => 'olivia@example.com']);

    $second = app(CreateWorkspace::class)->create($mia, 'mia-lab', 'Mia Lab');
    $second->forceFill(['onboarded_at' => now()])->save();


    $invitation = new WorkspaceInvitation(['email' => 'ivy@example.com', 'role' => 'member']);
    $invitation->workspace()->associate($workspace);
    $invitation->inviter()->associate($owner);
    $plainInvite = $invitation->refreshToken();
    $invitation->save();
    $ivy = user('Ivy Invitee', 'ivy@example.com', 'ivy-password-1');
    // Signed up, never clicked the verification link: it must still work after the upgrade.
    $uma = user('Uma Unverified', 'uma@example.com', 'uma-password-1');
    $uma->forceFill(['email_verified_at' => null])->save();
    $verifyUrl = URL::temporarySignedRoute('verification.verify', now()->addHours(10), ['id' => $uma->id, 'hash' => sha1($uma->email)]);

    // Machines: one plain, one to be enrolled through the daemon route (php-http.ts), and
    // a join token left unused for a machine that enrols after the upgrade.
    $web = Machine::factory()->for($workspace)->create(['name' => 'web-1', 'ip_address' => '203.0.113.10', 'provider' => 'Hetzner']);
    $db = Machine::factory()->for($workspace)->create(['name' => 'db-1', 'ip_address' => '203.0.113.11', 'provider' => 'Hetzner']);
    $join = app(CreateJoinCommand::class)->create($workspace, $owner, minutes: 600);
    $joinLater = app(CreateJoinCommand::class)->create($workspace, $owner, minutes: 600);

    $job = DaemonJob::query()->forceCreate([
        'id' => (string) Str::uuid(), 'machine_id' => $web->id, 'kind' => 'service_logs', 'state' => 'succeeded',
        'command' => ['actor' => 'olivia@example.com', 'job' => ['type' => 'service_logs', 'service' => 'docker:abc', 'env' => ['SECRET' => 'daemon-job-secret']]],
        'log' => ['line one', 'line two'], 'result' => ['ok' => true],
    ]);

    [$mcp, $mcpSecret] = McpToken::issueKey($workspace, $owner, 'Claude desktop', ['read', 'write']);
    [$api, $apiSecret] = McpToken::issueKey($workspace, $owner, 'CI key', ['read', 'write'], McpToken::API);

    $status = WorkspaceStatusPage::query()->forceCreate(['workspace_id' => $workspace->id, 'slug' => 'acme-status', 'title' => 'Acme status', 'machines' => [$web->id, $db->id], 'enabled' => true, 'public' => true]);
    // The machine status page (the community edition's kind), on a custom domain too.
    $machineStatus = StatusPage::query()->forceCreate(['machine_id' => $web->id, 'slug' => 'web-status', 'title' => 'Web status', 'enabled' => true, 'public' => true]);
    $domain = WorkspaceDomain::query()->create(['workspace_id' => $workspace->id, 'hostname' => 'status.acme.test', 'purpose' => WorkspaceDomain::STATUS, 'status_page_slug' => 'web-status', 'state' => 'active', 'verified_at' => now(), 'checked_at' => now()]);
    CustomDomains::forget(); // as the domains controller does after a change
    $subscriberToken = Str::random(40);
    $subscriber = StatusSubscriber::query()->forceCreate(['subscribable_type' => $machineStatus->getMorphClass(), 'subscribable_id' => $machineStatus->id, 'email' => 'sub@example.com', 'token' => $subscriberToken, 'confirmed_at' => now()]);

    $monitor = Monitor::query()->forceCreate(['workspace_id' => $workspace->id, 'machine_id' => $web->id, 'name' => 'Homepage', 'type' => 'http', 'url' => $fake.'/monitor', 'interval_seconds' => 60, 'timeout_seconds' => 10]);

    $newBackup = BackupDestination::query()->forceCreate([
        'workspace_id' => $workspace->id, 'name' => 'New bucket', 'type' => 's3',
        'settings' => ['bucket' => 'acme-new', 'region' => 'eu-central-1', 'key' => 'AKIANEWKEY', 'secret' => 'new-secret-value'], 'status' => 'ok',
    ]);

    // Cache entries the PHP app keeps in Redis (PHP-serialized).
    Cache::put('upgrade-sim:string', 'from php', 3600);
    Cache::forever('upgrade-sim:array', ['name' => 'web-1', 'ports' => [80, 443]]);
    Cache::put('upgrade-sim:number', 41, 3600);

    $manifest['new'] = [
        'admin' => ['id' => $admin->id, 'email' => 'adam@example.com', 'password' => 'adam-password-1'],
        'mia' => ['id' => $mia->id, 'email' => 'mia@example.com', 'password' => 'mia-password-1'],
        'cora' => ['id' => $cora->id, 'email' => 'cora@example.com', 'password' => 'cora-password-1', 'role_id' => $role->id],
        'nina' => ['id' => $nina->id, 'email' => 'nina@example.com', 'password' => 'nina-password-1'],
        'pat' => ['id' => $pat->id, 'email' => 'pat@example.com', 'password' => 'pat-password-1'],
        'ivy' => ['id' => $ivy->id, 'email' => 'ivy@example.com', 'password' => 'ivy-password-1'],
        'uma' => ['id' => $uma->id, 'email' => 'uma@example.com', 'password' => 'uma-password-1', 'verify_url' => $verifyUrl],
        'second_workspace' => ['id' => $second->id, 'slug' => $second->slug],
        'domain' => ['id' => $domain->id, 'hostname' => 'status.acme.test'],
        'invitation' => ['id' => $invitation->id, 'token' => $plainInvite, 'url' => url('/invitations/'.$plainInvite)],
        'machines' => ['web' => $web->id, 'db' => $db->id],
        'join_token' => $join['token'] ?? null,
        'join_token_later' => $joinLater['token'] ?? null,
        'daemon_job' => $job->id,
        'mcp' => ['id' => $mcp->id, 'secret' => $mcpSecret],
        'api' => ['id' => $api->id, 'secret' => $apiSecret],
        'status_page' => ['id' => $machineStatus->id, 'slug' => 'web-status', 'workspace_page' => $status->id],
        'subscriber' => ['id' => $subscriber->id, 'token' => $subscriberToken, 'confirm_url' => $subscriber->confirmUrl(), 'unsubscribe_url' => $subscriber->unsubscribeUrl()],
        'monitor' => $monitor->id,
        'backup' => ['id' => $newBackup->id, 'secret' => 'new-secret-value'],
        'unsubscribe_url' => Unsubscribes::url('adam@example.com', 'alerts', $workspace->id),
    ];
    save($manifest, $manifestPath);
    echo "seeded the new-key data\n";
    exit(0);
}

if ($phase === 'jobs') {
    // Work left in the queues when the PHP panel stops. The default connection is Redis, as in
    // the self-hosted compose file: jobs, a delayed one due soon and one due in ten minutes, one
    // a worker had reserved, a queued mailable. The database queue (the default of a plain
    // install) gets a job and a reserved one too. Plus a job that had already failed.
    $web = Machine::query()->findOrFail($manifest['new']['machines']['web']);
    SendNtfy::dispatch('From PHP', 'queued before the upgrade');
    ApplyMachinePolicy::dispatch($web->id)->delay(now()->addMinutes(10));
    SendNtfy::dispatch('Due soon', 'delayed a little')->delay(now()->addSeconds(2));
    SendNtfy::dispatch('Reserved', 'a worker had it');
    Queue::connection('redis')->pop(); // reserved: in queues:default:reserved until retry_after
    $subscriber = StatusSubscriber::query()->findOrFail($manifest['new']['subscriber']['id']);
    Mail::to('sub@example.com')->queue(new StatusSubscribeConfirm($subscriber, 'Acme status'));
    $invitation = WorkspaceInvitation::query()->findOrFail($manifest['new']['invitation']['id']);
    Notification::route('mail', 'ivy@example.com')->notify(new WorkspaceInvitationSent($invitation, $manifest['new']['invitation']['url']));

    Queue::connection('database')->push(new SendNtfy('From PHP on the database queue', 'queued before the upgrade'));
    Queue::connection('database')->push(new SendNtfy('Reserved on the database queue', 'a worker had it'));
    DB::table('jobs')->orderByDesc('id')->limit(1)->update(['reserved_at' => now()->subMinutes(5)->getTimestamp(), 'attempts' => 1]);
    DB::table('failed_jobs')->insert([
        'uuid' => (string) Str::uuid(), 'connection' => 'redis', 'queue' => 'default',
        'payload' => DB::table('jobs')->value('payload'), 'exception' => "RuntimeException: it failed under PHP\n#0 {main}", 'failed_at' => now(),
    ]);
    // A PHP scheduler stopped in the middle of monitors:run leaves its overlap lock behind.
    $held = [];
    foreach (app(Illuminate\Console\Scheduling\Schedule::class)->events() as $event) {
        if (str_contains((string) $event->command, 'monitors:run') && ! str_contains((string) $event->command, '--prune')) {
            $event->mutex->create($event);
            $held[] = $event->mutexName();
        }
    }
    $redis = Illuminate\Support\Facades\Redis::connection();
    $manifest['jobs'] = [
        'held_mutexes' => $held,
        'database' => DB::table('jobs')->count(),
        'redis' => ['ready' => $redis->llen('queues:default'), 'delayed' => $redis->zcard('queues:default:delayed'), 'reserved' => $redis->zcard('queues:default:reserved')],
        'failed' => DB::table('failed_jobs')->count(),
        'payloads' => DB::table('jobs')->orderBy('id')->pluck('payload')->all(),
    ];
    save($manifest, $manifestPath);
    echo 'queued '.$manifest['jobs']['database'].' database jobs; redis '.json_encode($manifest['jobs']['redis'])."\n";
    exit(0);
}

fwrite(STDERR, "unknown phase {$phase}\n");
exit(1);
