<?php
/* Oracle probe for next/tests/Unit/Http/SettingsSecurityProps.test.ts: the Security page's own props. */

use App\Models\AccountEvent;
use App\Models\User;
use Illuminate\Support\Facades\DB;

uses(Tests\TestCase::class, Illuminate\Foundation\Testing\RefreshDatabase::class);

function settings_probe_dump(string $name, mixed $data): void
{
    @mkdir(__DIR__.'/out', 0777, true);
    file_put_contents(__DIR__."/out/{$name}.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
}

test('settings security props', function () {
    config(['app.key' => 'base64:xemUQEJt2rk3fJUE9BbIKLYxaOwqNX9LZVc3oLWKWO0=', 'services.github.client_id' => 'id', 'services.github.client_secret' => 'secret', 'services.google.client_id' => null]);
    $this->travelTo(Carbon\CarbonImmutable::parse('2026-12-03T10:00:00Z'));
    $user = User::factory()->create(['name' => 'Ada', 'email' => 'ada@example.com']);
    $user->socialAccounts()->create(['provider' => 'github', 'provider_id' => '42', 'email' => 'ada@github.test']);
    $this->travelTo(Carbon\CarbonImmutable::parse('2026-12-03T11:00:00Z'));
    AccountEvent::record($user, 'password.changed');
    $chrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
    $firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0';
    DB::table('sessions')->insert([
        ['id' => 'sess-a', 'user_id' => $user->id, 'ip_address' => '10.0.0.1', 'user_agent' => $chrome, 'payload' => base64_encode('{"_token":"x"}'), 'last_activity' => 1796295600],
        ['id' => 'sess-b', 'user_id' => $user->id, 'ip_address' => '10.0.0.2', 'user_agent' => $firefox, 'payload' => base64_encode('{"_token":"y"}'), 'last_activity' => 1796299200],
        ['id' => 'sess-c', 'user_id' => $user->id, 'ip_address' => '10.0.0.3', 'user_agent' => $firefox, 'payload' => base64_encode('{"impersonator_id":1}'), 'last_activity' => 1796299300],
        ['id' => 'sess-d', 'user_id' => $user->id, 'ip_address' => '10.0.0.4', 'user_agent' => null, 'payload' => 'not json', 'last_activity' => 1796299400],
    ]);

    $props = $this->actingAs($user)
        ->withSession(['auth.password_confirmed_at' => time()])
        ->get(route('security.edit'))
        ->viewData('page')['props'];

    settings_probe_dump('settings-security', array_intersect_key($props, array_flip([
        'canManageTwoFactor', 'canManagePasskeys', 'passkeys', 'passwordRules', 'hasPassword', 'connectedAccounts', 'devices', 'securityEvents', 'twoFactorEnabled', 'requiresConfirmation',
    ])));
});
