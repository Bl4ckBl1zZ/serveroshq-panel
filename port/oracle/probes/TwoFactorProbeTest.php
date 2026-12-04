<?php
/*
 * Oracle probe for the two-factor port (next/tests/Unit/Fortify/TwoFactorEndpoints.test.ts):
 *   port/oracle/run.sh vendor/bin/pest port/oracle/probes/TwoFactorProbeTest.php
 */

use App\Models\User;

uses(Tests\TestCase::class, Illuminate\Foundation\Testing\RefreshDatabase::class);

function two_factor_probe_dump(string $name, mixed $data): void
{
    @mkdir(__DIR__.'/out', 0777, true);
    file_put_contents(__DIR__."/out/{$name}.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
}

test('two-factor middleware and limiter', function () {
    $out = [];
    $social = User::factory()->withoutPassword()->create();
    $r = $this->actingAs($social)->postJson(route('two-factor.enable'));
    $out['enable_without_password_json'] = [$r->status(), $r->json()];
    $r = $this->actingAs($social)->post(route('two-factor.enable'));
    $out['enable_without_password_browser'] = [$r->status(), $r->headers->get('Location')];
    auth()->logout();
    $this->flushSession();

    $user = User::factory()->withTwoFactor()->create(['two_factor_secret' => encrypt('JBSWY3DPEHPK3PXP')]);
    $this->post(route('login.store'), ['email' => $user->email, 'password' => 'password']);
    $statuses = [];
    foreach (range(1, 6) as $i) {
        $statuses[] = $this->postJson(route('two-factor.login.store'), ['code' => 'x'.$i])->status();
    }
    $out['challenge_wrong_codes'] = $statuses;
    two_factor_probe_dump('two-factor', $out);
    expect(true)->toBeTrue();
});
