<?php
/*
 * Oracle probe for the workspace basics port (shared props on a workspace page,
 * custom domains, extension nav items, GitHub App setup access):
 *   port/oracle/run.sh vendor/bin/pest port/oracle/probes/WorkspaceBasicsProbeTest.php
 * Writes port/oracle/probes/out/workspace-basics-*.json (copied to next/tests/fixtures/http/).
 */

use App\Http\Controllers\GitHubAppSetupController;
use App\Http\Middleware\RecordWorkspaceVisit;
use App\Http\Middleware\SendToCustomDomain;
use App\Models\Machine;
use App\Models\User;
use App\Models\Workspace;
use App\Models\WorkspaceDomain;
use App\Support\Domains\CustomDomains;
use App\Support\Extensions\AdminNavItem;
use App\Support\Extensions\Extensions;
use App\Support\Extensions\NavItem;
use App\Support\Extensions\SettingsItem;
use App\Support\Extensions\UpgradeLink;
use App\Support\Workspaces\Dashboard;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Route;
use Inertia\Inertia;

uses(Tests\TestCase::class, Illuminate\Foundation\Testing\RefreshDatabase::class);

function wb_dump(string $name, mixed $data): void
{
    @mkdir(__DIR__.'/out', 0777, true);
    file_put_contents(__DIR__."/out/{$name}.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
}

function wb_route(): void
{
    test()->withoutVite();
    Route::domain(Dashboard::host())
        ->middleware(['web', 'auth', RecordWorkspaceVisit::class, SendToCustomDomain::class])
        ->get('{workspace:slug}/probe', fn (Workspace $workspace) => Inertia::render('Probe', []))
        ->name('workspace.probe');
    app('router')->getRoutes()->refreshNameLookups();
}

function wb_extensions(): void
{
    $ext = app(Extensions::class);
    $ext->setUpgradeLink(new UpgradeLink(label: 'Billing', route: 'workspace.settings.general'));
    $ext->addNavItem(new NavItem(key: 'ledger', label: 'Ledger', icon: 'book', path: 'ledger', group: 'manage', components: ['ledger/Index'], after: 'machines'));
    $ext->addNavItem(new NavItem(key: 'hidden', label: 'Hidden', icon: 'x', path: 'hidden', group: 'manage', visible: fn () => false));
    $ext->addSettingsItem(new SettingsItem(key: 'sso', label: 'Single sign-on', icon: 'key', path: 'settings/sso', group: 'workspace', component: 'settings/Sso', keywords: 'saml', sections: [['label' => 'Domains', 'anchor' => 'domains']], description: 'Sign in with your IdP'));
    $ext->addAdminNavItem(new AdminNavItem(key: 'sales', label: 'Sales', icon: 'chart', path: '/admin/sales', group: 'growth', visible: fn (User $user) => true));
    $ext->addAdminNavItem(new AdminNavItem(key: 'leads', label: 'Leads', icon: 'user', path: '/admin/leads', group: 'growth', before: 'sales', visible: fn (User $user) => true));
    $ext->addAdminNavItem(new AdminNavItem(key: 'deals', label: 'Deals', icon: 'coins', path: '/admin/deals', group: 'growth', after: 'notes', visible: fn (User $user) => true));
    $ext->addAdminNavItem(new AdminNavItem(key: 'notes', label: 'Notes', icon: 'note', path: '/admin/notes', group: 'growth', after: 'sales', visible: fn (User $user) => true));
    $ext->addAdminNavItem(new AdminNavItem(key: 'lost', label: 'Lost', icon: 'x', path: '/admin/lost', group: 'growth', before: 'nowhere', visible: fn (User $user) => true));
    $ext->addAdminNavItem(new AdminNavItem(key: 'staff-only', label: 'Staff', icon: 'x', path: '/admin/staff', group: 'customers'));
    $ext->addAdminNavItem(new AdminNavItem(key: 'status', label: 'Status', icon: 'wrench', path: 'https://status.example', group: 'tools', badge: 'new', external: true, visible: fn (User $user) => true));
}

function wb_seed(): array
{
    test()->travelTo(Carbon\CarbonImmutable::parse('2026-12-03T10:00:00Z'));
    $owner = User::factory()->create(['name' => 'Ada Owner', 'email' => 'ada@example.com']);
    $member = User::factory()->create(['name' => 'Bo Member', 'email' => 'bo@example.com']);
    $acme = Workspace::factory()->create(['owner_id' => $owner->id, 'name' => 'Acme', 'slug' => 'acme']);
    $acme->members()->attach($member, ['role' => 'member']);
    $other = Workspace::factory()->create(['owner_id' => $owner->id, 'name' => 'Beta', 'slug' => 'beta']);
    $other->members()->attach($member, ['role' => 'admin']);
    Machine::factory()->for($acme)->create(['name' => 'web-1', 'services_count' => 1, 'last_backup_at' => now()]);
    $acme->forceFill(['theme_css' => "body { color: red; }\n", 'theme_draft_css' => "body { color: blue; }\n", 'theme_draft_user_id' => $owner->id])->save();

    return [$owner, $member, $acme, $other];
}

test('workspace page shared props', function () {
    [$owner, $member, $acme] = wb_seed();
    wb_route();
    wb_extensions();

    $props = $this->actingAs($owner)->get(Dashboard::url('acme', '/probe'))->viewData('page')['props'];
    unset($props['auth']);
    wb_dump('workspace-basics-owner', $props);

    $off = $this->actingAs($member)->get(Dashboard::url('acme', '/probe?theme=off'))->viewData('page')['props'];
    wb_dump('workspace-basics-member', ['workspaceTheme' => $off['workspaceTheme'], 'setupGuide' => $off['setupGuide'], 'setupStepsLeft' => $off['setupStepsLeft'], 'githubAppSetup' => $off['githubAppSetup']]);

    wb_dump('workspace-basics-extensions', [
        'nav' => app(Extensions::class)->navFor($acme, $owner),
        'settings' => app(Extensions::class)->settingsFor($acme, $owner),
        'upgrade' => app(Extensions::class)->upgradeFor($acme),
        'adminNavAdmin' => app(Extensions::class)->adminNavFor(tap($owner)->forceFill(['is_admin' => true])),
        'adminNavGuest' => app(Extensions::class)->adminNavFor(null),
        'visits' => DB::table('workspace_visits')->orderBy('id')->get(['workspace_id', 'user_id', 'day', 'source'])->all(),
    ]);
});

test('custom domain', function () {
    [$owner, $member, $acme] = wb_seed();
    wb_route();
    $acme->domains()->create(['purpose' => WorkspaceDomain::DASHBOARD, 'hostname' => 'ops.acme.test', 'state' => 'active', 'verified_at' => now()]);
    CustomDomains::forget();

    $res = $this->actingAs($member)->get('https://ops.acme.test/probe');
    $page = $res->viewData('page');
    $sent = $this->actingAs($member)->get(Dashboard::url('acme', '/probe?x=1'));

    wb_dump('workspace-basics-custom-domain', [
        'url' => $page['url'],
        'workspaces' => $page['props']['workspaces'],
        'workspaceBase' => $page['props']['workspaceBase'],
        'setupGuideHrefs' => collect($page['props']['setupGuide']['groups'])->flatMap(fn ($g) => collect($g['steps'])->pluck('href'))->all(),
        'themeSettingsUrl' => $page['props']['workspaceTheme']['settingsUrl'],
        'sendToCustomDomain' => [$sent->status(), $sent->headers->get('Location')],
        'routes' => [
            'home' => route('workspace.home', ['workspace' => 'acme']),
            'machines' => route('workspace.machines.index', ['workspace' => 'acme']),
            'machinesQuery' => route('workspace.machines.index', ['workspace' => 'acme', 'tab' => 'all']),
            'machinesRelative' => route('workspace.machines.index', ['workspace' => 'acme'], false),
            'homeRelative' => route('workspace.home', ['workspace' => 'acme'], false),
            'beta' => route('workspace.machines.index', ['workspace' => 'beta']),
            'mcp' => route('mcp', ['workspace' => 'acme']),
            'go' => route('workspace.domains.go', ['workspace' => 'acme', 'to' => '/machines']),
        ],
        'resolve' => [
            'ops' => CustomDomains::resolve('OPS.acme.test'),
            'dashboard' => CustomDomains::resolve(Dashboard::host()),
            'unknown' => CustomDomains::resolve('nope.example'),
        ],
        'host' => $acme->host(),
        'wsUrl' => $acme->url('machines'),
    ]);
});

test('github app setup access', function () {
    config()->set('serveros.edition', 'self-hosted');
    $first = User::factory()->create();
    $second = User::factory()->create();
    $admin = User::factory()->create(['is_admin' => true]);
    $mine = Workspace::factory()->create(['owner_id' => $first->id]);
    $theirs = Workspace::factory()->create(['owner_id' => $second->id]);
    $admins = Workspace::factory()->create(['owner_id' => $admin->id]);
    $mine->members()->syncWithoutDetaching([$second->id => ['role' => 'admin']]);

    $out = [
        'firstOwner' => GitHubAppSetupController::canManage($first, $mine),
        'secondOwner' => GitHubAppSetupController::canManage($second, $theirs),
        'adminOwner' => GitHubAppSetupController::canManage($admin, $admins),
        'notOwner' => GitHubAppSetupController::canManage($second, $mine),
        'guest' => GitHubAppSetupController::canManage(null, $mine),
    ];
    config()->set('serveros.edition', 'cloud');
    $out['cloud'] = GitHubAppSetupController::canManage($first, $mine);
    wb_dump('workspace-basics-github-app', $out);
});

test('send to custom domain', function () {
    [$owner, $member, $acme] = wb_seed();
    wb_route();
    $acme->domains()->create(['purpose' => WorkspaceDomain::DASHBOARD, 'hostname' => 'ops.acme.test', 'state' => 'active', 'verified_at' => now()]);
    CustomDomains::forget();
    config()->set('session.domain', '.serveros.test');

    $url = Dashboard::url('acme', '/probe?x=1');
    $plain = $this->actingAs($member)->get($url);
    $json = $this->actingAs($member)->getJson($url);
    $version = (string) app(App\Http\Middleware\HandleInertiaRequests::class)->version(request());
    $inertia = $this->actingAs($member)->withHeaders(['X-Inertia' => 'true', 'X-Inertia-Version' => $version])->get($url);
    $this->flushHeaders();
    $cookieDomain = fn ($res) => collect($res->headers->getCookies())->first(fn ($c) => $c->getName() === config('session.cookie'))?->getDomain();
    $dashboard = $this->get(Dashboard::url('acme', '/probe'));
    $custom = $this->get('https://ops.acme.test/probe');

    wb_dump('workspace-basics-send', [
        'plain' => [$plain->status(), $plain->headers->get('Location')],
        'json' => $json->status(),
        'inertia' => [$inertia->status(), $inertia->headers->get('X-Inertia-Location')],
        'sessionCookieDomain' => ['dashboard' => $cookieDomain($dashboard), 'custom' => $cookieDomain($custom)],
    ]);
});
