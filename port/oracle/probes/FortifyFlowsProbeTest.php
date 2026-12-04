<?php
/*
 * Oracle probe for the Fortify flows port (register, forgot/reset password, verify
 * email, confirm password): page props after a full visit.
 *   port/oracle/run.sh vendor/bin/pest port/oracle/probes/FortifyFlowsProbeTest.php
 */

use App\Models\User;

uses(Tests\TestCase::class, Illuminate\Foundation\Testing\RefreshDatabase::class);

function fortify_probe_dump(string $name, mixed $data): void
{
    @mkdir(__DIR__.'/out', 0777, true);
    file_put_contents(__DIR__."/out/{$name}.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
}

test('fortify page props', function () {
    fortify_probe_dump('fortify-register', $this->get('/register')->viewData('page')['props']);
    fortify_probe_dump('fortify-forgot-password', $this->get('/forgot-password')->viewData('page')['props']);
    fortify_probe_dump('fortify-reset-password', $this->get('/reset-password/abc123?email=sam%40example.com')->viewData('page')['props']);
    $user = User::factory()->unverified()->create(['name' => 'Sam Doe', 'email' => 'sam@example.com']);
    fortify_probe_dump('fortify-verify-email', $this->actingAs($user)->get('/email/verify')->viewData('page')['props']);
    fortify_probe_dump('fortify-confirm-password', $this->actingAs($user)->get('/user/confirm-password')->viewData('page')['props']);
    $this->freezeTime();
    $this->actingAs($user)->withSession(['auth.password_confirmed_at' => now()->unix() - 5]);
    $r = $this->getJson('/user/confirmed-password-status');
    fortify_probe_dump('fortify-confirmed-status', ['json' => $r->json(), 'retry' => $r->headers->get('X-Retry-After'), 'status' => $r->status()]);
    $r = $this->post('/forgot-password', ['email' => 'nobody@example.com']);
    fortify_probe_dump('fortify-forgot-unknown', ['status' => $r->status(), 'session_status' => session('status'), 'errors' => session('errors')?->toArray()]);
});
