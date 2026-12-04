<?php
/*
 * Oracle probe for the projects pages (projects-code). Writes
 * port/oracle/probes/out/projects-*.json:
 *   port/oracle/run.sh vendor/bin/pest port/oracle/probes/ProjectsProbeTest.php
 */

use App\Models\DaemonJob;
use App\Models\Machine;
use App\Models\Project;
use App\Models\Workspace;
use App\Support\Projects\ProjectNetwork;
use App\Support\ServiceTemplates\ServiceTemplateCatalog;
use App\Support\ServiceTemplates\TemplateDeployment;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Str;

uses(Tests\TestCase::class, Illuminate\Foundation\Testing\RefreshDatabase::class);

function pp_dump(string $name, mixed $data): void
{
    @mkdir(__DIR__.'/out', 0777, true);
    file_put_contents(__DIR__."/out/{$name}.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
}

function pp_machine(Workspace $workspace, string $name, string $ip, array $services): Machine
{
    $machine = Machine::factory()->for($workspace)->create(['name' => $name, 'ip_address' => $ip, 'provider' => 'Hetzner']);
    $machine->forceFill(['uid' => (string) Str::uuid(), 'last_seen_at' => now(), 'daemon_version' => '0.1.1-pre.40', 'inventory' => ['services' => $services], 'facts' => ['docker_version' => '27.3.1', 'interfaces' => [['name' => 'docker0', 'addresses' => ['172.17.0.1/16']]]]])->save();

    return $machine;
}

function pp_deploy(Machine $machine, string $service, array $job): DaemonJob
{
    return DaemonJob::query()->create([
        'id' => (string) Str::uuid(), 'machine_id' => $machine->id, 'user_id' => $machine->workspace->owner_id,
        'kind' => 'deploy', 'service' => $service, 'state' => 'succeeded', 'command' => ['job' => $job], 'result' => [],
    ]);
}

test('projects pages props', function () {
    config()->set('daemon.commands_enabled', true);
    config()->set('daemon.gateway_internal_url', 'http://127.0.0.1:8090');
    config()->set('daemon.gateway_secret', 'test-gateway-secret');
    config()->set('services.github_app.webhook_secret', 'hook-secret');
    Http::fake(['127.0.0.1:8090/*' => Http::response(['queued' => true], 202)]);
    $this->travelTo('2026-05-01 10:00:00');

    $workspace = Workspace::factory()->create(['slug' => 'northwind', 'name' => 'Northwind']);
    $owner = $workspace->owner;
    $web = pp_machine($workspace, 'web-1', '203.0.113.10', [['key' => 'docker:shop', 'name' => 'serveros-shop-aaaaaaaaaaaa', 'kind' => 'app', 'status' => 'running', 'details' => ['image' => 'serveros/shop:abc']]]);
    $db = pp_machine($workspace, 'db-1', '203.0.113.20', [['key' => 'docker:pg', 'name' => 'serveros-shop-db-postgres-1', 'kind' => 'container', 'status' => 'running', 'details' => ['compose_project' => 'serveros-shop-db']]]);
    $stage = pp_machine($workspace, 'stage-1', '203.0.113.30', []);
    pp_deploy($web, 'shop', ['type' => 'deploy', 'service' => 'shop', 'repo' => 'https://github.com/acme/shop', 'commit' => str_repeat('a', 40), 'env' => ['APP_ENV' => 'production'], 'port' => 3000, 'domains' => ['shop.example.com']]);
    $spec = (new TemplateDeployment(app(ServiceTemplateCatalog::class)->find('postgres'), $db, ['service' => 'shop-db', 'port' => 5432, 'env' => ['POSTGRES_PASSWORD' => 's3cret']]))->job();
    pp_deploy($db, 'shop-db', json_decode(json_encode($spec), true));

    $base = $workspace->url();
    $this->actingAs($owner)->post($base.'/projects', ['name' => 'Shop'])->assertRedirect();
    $project = Project::query()->sole();
    $this->actingAs($owner)->post($base."/projects/{$project->uid}/nodes", ['machine' => $web->id, 'name' => 'shop']);
    $this->actingAs($owner)->post($base."/projects/{$project->uid}/nodes", ['machine' => $db->id, 'name' => 'shop-db']);
    $nodes = $project->nodes()->get()->keyBy('name');
    $this->actingAs($owner)->post($base."/projects/{$project->uid}/links", ['app' => $nodes['shop']->id, 'resource' => $nodes['shop-db']->id]);
    foreach ([[$web, 'web-key'], [$db, 'db-key']] as [$machine, $key]) {
        $job = DaemonJob::query()->where('machine_id', $machine->id)->where('kind', 'network')->latest()->first();
        $job->forceFill(['state' => 'succeeded', 'result' => ['public_key' => $key]])->save();
        app(ProjectNetwork::class)->jobFinished($job->fresh());
    }
    $workspace->githubInstallations()->create(['installation_id' => 42, 'account_login' => 'acme', 'account_type' => 'Organization']);
    $this->actingAs($owner)->post($base."/projects/{$project->uid}/environments", [
        'name' => 'Staging', 'source' => $project->production()->id, 'machines' => [$web->id => $stage->id, $db->id => $stage->id], 'copy_data' => true,
    ])->assertSessionHasNoErrors();
    $this->actingAs($owner)->patch($base."/projects/{$project->uid}/previews", ['enabled' => true, 'repo' => 'acme/shop', 'machine' => $stage->id, 'domain' => 'preview.example.com'])->assertSessionHasNoErrors();
    $empty = $workspace->projects()->create(['name' => 'Empty']);

    $staging = $project->environments()->where('name', 'Staging')->sole();
    pp_deploy($stage, 'shop-staging', ['type' => 'deploy', 'service' => 'shop-staging', 'repo' => 'https://github.com/acme/shop', 'commit' => str_repeat('b', 40), 'env' => ['APP_ENV' => 'staging', 'NEW' => '1'], 'domains' => [], 'port' => 3000]);

    $index = $this->actingAs($owner)->get($base.'/projects');
    pp_dump('projects-index', $index->viewData('page')['props']);
    $version = (string) ($index->viewData('page')['version'] ?? '');
    $partial = fn (string $url, string $component, string $keys) => $this->actingAs($owner)->withHeaders(['X-Inertia' => 'true', 'X-Inertia-Version' => $version, 'X-Inertia-Partial-Component' => $component, 'X-Inertia-Partial-Data' => $keys])->get($url)->json('props') + ($this->flushHeaders() ? [] : []);
    pp_dump('projects-index-import', $partial($base.'/projects', 'workspace/Projects', 'importSetup'));

    $url = $base."/projects/{$project->uid}?from={$staging->id}&to={$project->production()->id}&app={$nodes['shop']->id}";
    $show = $this->actingAs($owner)->get($url);
    pp_dump('projects-show', ['uid' => $project->uid, 'props' => $show->viewData('page')['props']]);
    pp_dump('projects-show-partial', $partial($url, 'workspace/ProjectShow', 'candidates,promotion,settings,repos'));
    pp_dump('projects-show-empty', $this->actingAs($owner)->get($base."/projects/{$empty->uid}")->viewData('page')['props']);
    expect(true)->toBeTrue();
});
