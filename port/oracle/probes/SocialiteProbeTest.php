<?php
/*
 * Oracle probe for the Socialite port (google, github drivers): auth URLs, the token
 * exchange and user fetch requests, and the mapped users.
 *   port/oracle/run.sh vendor/bin/pest port/oracle/probes/SocialiteProbeTest.php
 */

use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Laravel\Socialite\Facades\Socialite;

uses(Tests\TestCase::class, Illuminate\Foundation\Testing\RefreshDatabase::class);

function socialite_probe_dump(string $name, mixed $data): void
{
    @mkdir(__DIR__.'/out', 0777, true);
    file_put_contents(__DIR__."/out/{$name}.json", json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
}

beforeEach(function () {
    config()->set('serveros.coming_soon', false);
    foreach (['google', 'github'] as $provider) {
        config()->set("services.{$provider}.client_id", 'id');
        config()->set("services.{$provider}.client_secret", 'sec ret~');
    }
});

test('socialite redirects', function () {
    $out = [];
    $r = $this->withSession(['oauth.google_hd_hint' => 'acme.com'])->get('/auth/google/redirect');
    $out['google_hd'] = ['location' => $r->headers->get('Location'), 'state' => session('state')];
    $r = $this->get('/auth/google/redirect');
    $out['google'] = ['location' => $r->headers->get('Location'), 'state' => session('state')];
    $r = $this->get('/auth/github/redirect');
    $out['github'] = ['location' => $r->headers->get('Location'), 'state' => session('state')];
    socialite_probe_dump('socialite-redirects', $out);
});

test('socialite users', function () {
    $json = fn (array $data) => new GuzzleHttp\Psr7\Response(200, ['Content-Type' => 'application/json'], json_encode($data));
    $queues = [
        'github' => [
            $json(['access_token' => 'gh-token', 'scope' => 'user:email', 'token_type' => 'bearer']),
            $json(['id' => 42, 'node_id' => 'N42', 'login' => 'ada', 'name' => 'Ada', 'email' => null, 'avatar_url' => 'https://avatars.githubusercontent.com/u/42']),
            $json([['email' => 'other@example.com', 'primary' => false, 'verified' => true], ['email' => 'ada@example.com', 'primary' => true, 'verified' => true]]),
        ],
        'google' => [
            $json(['access_token' => 'g-token', 'refresh_token' => 'g-refresh', 'expires_in' => 3599, 'scope' => 'openid email profile']),
            $json(['sub' => '777', 'name' => 'Ada L', 'email' => 'ada@gmail.com', 'email_verified' => true, 'picture' => 'https://lh3.googleusercontent.com/a/x=s96-c', 'hd' => 'gmail.com']),
        ],
    ];
    $out = ['requests' => []];
    foreach (['github', 'google'] as $provider) {
        $history = [];
        $stack = GuzzleHttp\HandlerStack::create(new GuzzleHttp\Handler\MockHandler($queues[$provider]));
        $stack->push(GuzzleHttp\Middleware::history($history));
        $this->get("/auth/{$provider}/redirect");
        $state = session('state');
        $request = Illuminate\Http\Request::create("https://serveros.test/auth/{$provider}/callback", 'GET', ['code' => 'the code', 'state' => $state]);
        $request->setLaravelSession(app('session.store'));
        $driver = Socialite::driver($provider);
        $driver->setRequest($request)->setHttpClient(new GuzzleHttp\Client(['handler' => $stack]));
        $user = $driver->user();
        $out[$provider] = [
            'id' => $user->getId(), 'nickname' => $user->getNickname(), 'name' => $user->getName(), 'email' => $user->getEmail(), 'avatar' => $user->getAvatar(),
            'raw' => $user->getRaw(), 'attributes' => $user->attributes, 'token' => $user->token, 'refreshToken' => $user->refreshToken, 'expiresIn' => $user->expiresIn, 'approvedScopes' => $user->approvedScopes,
        ];
        foreach ($history as $entry) {
            $out['requests'][] = [
                'method' => $entry['request']->getMethod(), 'url' => (string) $entry['request']->getUri(), 'body' => (string) $entry['request']->getBody(),
                'accept' => $entry['request']->getHeaderLine('Accept'), 'authorization' => $entry['request']->getHeaderLine('Authorization'), 'content_type' => $entry['request']->getHeaderLine('Content-Type'),
            ];
        }
    }
    socialite_probe_dump('socialite-users', $out);
});
