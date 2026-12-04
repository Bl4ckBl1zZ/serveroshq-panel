<?php
/*
 * Oracle probe for the ui-projects-agents pages whose loaders aren't ported yet:
 *   port/oracle/run.sh vendor/bin/pest port/oracle/probes/ProjectsAgentsProbeTest.php
 * Writes port/oracle/probes/out/ui-projects-agents/*.json: the Inertia page objects
 * AgentTaskController, WorkflowController and WorkspaceCodeController send. The
 * Playwright spec next/e2e/specs/ui-projects-agents.spec.ts renders the React pages
 * with them (copied to next/tests/fixtures/ui-projects-agents/).
 */

use App\Enums\Plan;
use App\Models\AgentTask;
use App\Models\Machine;
use App\Models\Workspace;
use App\Support\Workflows\WorkflowSteps;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Str;

uses(Tests\TestCase::class, Illuminate\Foundation\Testing\RefreshDatabase::class);

function pa_dump(string $name, mixed $data): void
{
    @mkdir(__DIR__.'/out/ui-projects-agents', 0777, true);
    file_put_contents(__DIR__."/out/ui-projects-agents/{$name}.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
}

/** @return array{0: Workspace, 1: Machine} */
function pa_workspace(): array
{
    $workspace = Workspace::factory()->onPlan(Plan::Pro)->create(['name' => 'Acme', 'slug' => 'acme']);
    $workspace->owner->forceFill(['name' => 'Olive Owner', 'email' => 'olive@acme.dev', 'two_factor_secret' => encrypt('secret'), 'two_factor_confirmed_at' => now()])->save();
    $machine = Machine::factory()->for($workspace)->create(['name' => 'web-1']);
    $machine->forceFill([
        'uid' => (string) Str::uuid(),
        'last_seen_at' => now(),
        'inventory' => ['scanned_at' => now()->getTimestamp(), 'complete' => true, 'listeners' => [], 'services' => [
            ['key' => 'docker:agent1', 'name' => 'coding-agent-agent-1', 'kind' => 'app', 'manager' => 'docker', 'status' => 'running', 'ports' => [], 'details' => ['managed' => 'true']],
            ['key' => 'docker:aaa', 'name' => 'shop', 'kind' => 'app', 'manager' => 'docker', 'status' => 'running', 'ports' => [], 'details' => ['managed' => 'true', 'image' => 'ghcr.io/acme/shop:1']],
        ]],
    ])->save();

    return [$workspace, $machine->fresh()];
}

beforeEach(function () {
    config()->set('serveros.agents', true);
    config()->set('daemon.commands_enabled', true);
    config()->set('daemon.gateway_internal_url', 'http://127.0.0.1:8090');
    config()->set('daemon.gateway_secret', 'test-gateway-secret');
    Http::fake(['127.0.0.1:8090/*' => Http::response(['queued' => true], 202), '*' => Http::response('ok')]);
    Notification::fake();
    $this->withoutDefer();
    $this->travelTo(Carbon\CarbonImmutable::parse('2026-12-03T10:00:00Z'));
});

test('agents props', function () {
    [$workspace, $machine] = pa_workspace();
    $owner = $workspace->owner;

    pa_dump('agents-empty', $this->actingAs($owner)->get($workspace->url().'/agents')->assertOk()->viewData('page'));

    $this->actingAs($owner)->post($workspace->url().'/agents', [
        'prompt' => "Fix the coupon total at checkout.\nAdd a test.",
        'machine_id' => $machine->id, 'service' => 'docker:agent1', 'agent' => 'claude',
        'repo' => '', 'branch' => '', 'pull_request' => false, 'agents' => 2,
    ])->assertRedirect();
    $task = AgentTask::query()->sole();

    pa_dump('agents', $this->actingAs($owner)->get($workspace->url().'/agents')->assertOk()->viewData('page'));
    pa_dump('agent-task', $this->actingAs($owner)->get($workspace->url()."/agents/{$task->id}")->assertOk()->viewData('page'));
});

test('workflows props', function () {
    [$workspace, $machine] = pa_workspace();
    $owner = $workspace->owner;

    pa_dump('workflows-empty', $this->actingAs($owner)->get($workspace->url().'/workflows')->assertOk()->viewData('page'));

    $graph = WorkflowSteps::clean(['nodes' => [
        ['id' => 'trigger', 'kind' => 'trigger', 'x' => 0, 'y' => 0, 'title' => '', 'description' => '', 'rules' => ['event' => 'manual']],
        ['id' => 'restart', 'kind' => 'restart', 'x' => 0, 'y' => 200, 'title' => '', 'description' => '', 'rules' => ['machine_id' => $machine->id, 'service' => 'docker:aaa']],
        ['id' => 'alert', 'kind' => 'alert', 'x' => 0, 'y' => 400, 'title' => '', 'description' => '', 'rules' => ['subject' => '{{workflow}}: {{trigger}}', 'message' => 'Restarted', 'tone' => 'good']],
    ], 'edges' => [
        ['id' => 'e1', 'source' => 'trigger', 'port' => 'out', 'target' => 'restart'],
        ['id' => 'e2', 'source' => 'restart', 'port' => 'success', 'target' => 'alert'],
    ]]);
    $workflow = $workspace->workflows()->create([
        'name' => 'Restart shop', 'graph' => $graph, 'enabled' => true, 'run_as' => $workspace->owner_id, 'trigger' => 'manual',
    ]);
    $workflow->runs()->create([
        'state' => 'succeeded',
        'trigger' => ['kind' => 'manual', 'summary' => 'Run by hand', 'data' => []],
        'graph' => $graph,
        'steps' => ['trigger' => ['state' => 'succeeded', 'message' => 'Started', 'port' => 'out', 'edges' => ['e1']]],
        'frontier' => [],
        'logs' => [],
        'started_at' => now()->subMinutes(3),
        'finished_at' => now()->subMinutes(2),
    ]);

    pa_dump('workflows', $this->actingAs($owner)->get($workspace->url().'/workflows')->assertOk()->viewData('page'));
    pa_dump('workflow-editor', $this->actingAs($owner)->get($workspace->url()."/workflows/{$workflow->id}")->assertOk()->viewData('page'));
});

test('projects props', function () {
    [$workspace, $web] = pa_workspace();
    $owner = $workspace->owner;
    $db = Machine::factory()->for($workspace)->create(['name' => 'db-1', 'provider' => 'DigitalOcean']);
    $project = $workspace->projects()->create(['name' => 'Shop']);
    $environment = $project->production();
    $app = $project->nodes()->create(['machine_id' => $web->id, 'environment_id' => $environment->id, 'name' => 'web', 'kind' => 'app']);
    $database = $project->nodes()->create(['machine_id' => $db->id, 'environment_id' => $environment->id, 'name' => 'db', 'kind' => 'database', 'template' => 'postgres']);
    $project->links()->create(['app_node_id' => $app->id, 'resource_node_id' => $database->id])->forceFill(['state' => 'applied', 'env' => ['DATABASE_URL']])->save();
    $workspace->projects()->create(['name' => 'Blog']);

    pa_dump('projects', $this->actingAs($owner)->get($workspace->url().'/projects')->assertOk()->viewData('page'));
    pa_dump('project-show', $this->actingAs($owner)->get($workspace->url()."/projects/{$project->uid}")->assertOk()->viewData('page'));
});

test('code props', function () {
    [$workspace, $web] = pa_workspace();
    $owner = $workspace->owner;
    $db = Machine::factory()->for($workspace)->create(['name' => 'db-1', 'provider' => 'DigitalOcean']);
    $db->forceFill(['inventory' => ['scanned_at' => now()->getTimestamp(), 'complete' => true, 'listeners' => [], 'services' => [
        ['key' => 'systemd:postgresql.service', 'name' => 'postgres', 'kind' => 'database', 'manager' => 'systemd', 'status' => 'running', 'ports' => [5432], 'details' => ['managed' => 'true']],
    ]]])->save();
    $project = $workspace->projects()->create(['name' => 'Shop']);
    $environment = $project->production();
    $app = $project->nodes()->create(['machine_id' => $web->id, 'environment_id' => $environment->id, 'name' => 'web', 'kind' => 'app']);
    $database = $project->nodes()->create(['machine_id' => $db->id, 'environment_id' => $environment->id, 'name' => 'db', 'kind' => 'database', 'template' => 'postgres']);
    $project->links()->create(['app_node_id' => $app->id, 'resource_node_id' => $database->id])->forceFill(['state' => 'applied', 'env' => ['DATABASE_URL']])->save();

    pa_dump('code', $this->actingAs($owner)->get($workspace->url('/code'))->assertOk()->viewData('page'));
    pa_dump('code-setup', $this->actingAs($owner)->get($workspace->url('/code/setup'))->assertOk()->viewData('page'));
    pa_dump('code-changes', $this->actingAs($owner)->get($workspace->url('/code/changes'))->assertOk()->viewData('page'));
});
