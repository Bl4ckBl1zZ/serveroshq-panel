<?php
/*
 * Oracle probe for ActivityLine::describe / compact and ThemeBuilder::build (platform port).
 * Writes next/tests/fixtures/platform/activity_lines.json:
 *   port/oracle/run.sh vendor/bin/pest port/oracle/probes/PlatformActivityLineProbeTest.php
 */

use App\Models\Activity;
use App\Support\Activity\ActivityLine;
use App\Support\Theme\ThemeBuilder;

uses(Tests\TestCase::class);

test('platform activity line probe', function () {
    preg_match_all("/^\s*'([a-z0-9_]+\.[a-z0-9_.]+)' =>/m", file_get_contents(app_path('Support/Activity/ActivityLine.php')), $m);
    $actions = array_values(array_unique([...$m[1], 'made.up']));

    $rich = [
        'from' => 'old', 'to' => 'new', 'role' => 'admin', 'provider' => 'Hetzner', 'count' => 1, 'machines' => 1, 'seconds' => 90, 'minutes' => 5,
        'packages' => 1, 'security_only' => true, 'trigger' => 'push', 'upload' => 'app.zip', 'commit' => 'abc1234', 'data' => true, 'as' => 'copy',
        'image' => 'nginx:1', 'service' => 'web', 'level' => 'error', 'range' => '1h', 'search' => true, 'selected' => true, 'write' => true,
        'enabled' => true, 'action' => 'open', 'port' => 22, 'site' => 'shop', 'name' => 'snap', 'tailnet' => 'acme', 'login' => 'root',
        'expires' => '1 Jan 2027', 'waiting_key' => true, 'type' => 'saml', 'location' => 'fsn1', 'kept' => true, 'logs' => 1, 'metrics' => 1500000,
        'patterns' => 2, 'policy' => 'Strict', 'interval' => 'monthly', 'until' => '1 Jan 2027', 'reason' => 'unpaid', 'days' => 7,
        'via' => 'sso', 'domain' => 'acme.dev', 'mode' => 'auto', 'ok' => true, 'kind' => 'oauth', 'channel' => 'slack', 'schedule' => 'daily',
        'destination' => 'S3', 'percent' => 91, 'restarts' => 3, 'retry' => true, 'no_cache' => true, 'deleted_data' => true, 'filtered' => true,
        'prune' => true, 'added' => 1, 'failed' => 1, 'expired' => false, 'version' => '1.2', 'fields' => ['region', 'tier'],
        'deploy_on_push' => true, 'push_branch' => 'main', 'maintenance' => true, 'password' => true, 'www' => true, 'redirects' => 1,
        'changed' => ['build_command', 'start_command'], 'revoked' => true, 'replicas' => 3, 'nodes' => ['db-1', 'db-2'], 'min' => 1, 'max' => 4,
        'cpu_target' => 70, 'cpus' => 1.5, 'memory_mb' => 512, 'new_address' => true, 'on' => true, 'digest' => 'sha256:1', 'username' => 'bot',
        'tags' => 'eu', 'regions' => 'eu-west', 'keep_days' => 30, 'host' => 'grafana.net', 'datasource' => 'prom', 'account' => 'acme',
        'project' => 'api', 'newer' => 'def', 'branch' => 'dev', 'members' => 2, 'removed' => 2, 'email' => 'a@b.c', 'sent' => 'x@y.z',
        'by_client' => true, 'person' => 'Ada', 'starts_at' => '2026-05-01T10:30:00Z', 'outcome' => 'all good', 'scheduled_for' => '2026-05-02T08:00:00Z',
        'batch' => 2, 'done' => 3, 'skipped' => 0, 'state' => 'failed', 'agents' => 3, 'waiting' => 2, 'steps' => 1, 'model' => 'gpt', 'size' => 's',
        'number' => 12, 'updated' => true, 'skipped_services' => 2, 'build_cache' => true, 'images' => 1, 'volumes' => 2, 'error' => 'boom',
        'cause' => 'timeout', 'command' => 'ls -la', 'workflow' => 'W', 'client' => 'Claude', 'change' => 'took_over', 'deleted' => true,
        'proxied' => true, 'key' => true, 'signed_out' => true, 'undo' => false, 'connection' => 'Okta',
    ];
    $variants = [
        [],
        $rich,
        array_merge($rich, [
            'count' => 3, 'machines' => 5, 'packages' => ['curl', 'git', 'jq', 'vim', 'htop', 'tmux', 'zsh'], 'security_only' => false, 'trigger' => 'hook:gitlab',
            'data' => false, 'level' => 'warn', 'search' => false, 'write' => false, 'enabled' => false, 'action' => 'remove', 'waiting_key' => false,
            'kept' => false, 'logs' => 2500, 'metrics' => 1, 'patterns' => 0, 'reason' => 'cancelled', 'via' => 'google_domain', 'mode' => 'request',
            'ok' => false, 'kind' => 'key', 'channel' => 'telegram', 'schedule' => 'off', 'retry' => false, 'no_cache' => false, 'interval' => 'annual',
            'deploy_on_push' => false, 'maintenance' => false, 'password' => false, 'www' => false, 'revoked' => false, 'regenerated' => true,
            'new_address' => false, 'on' => false, 'cpus' => 1, 'members' => 1, 'by_client' => false, 'state' => 'done', 'agents' => 1, 'steps' => 3,
            'updated' => false, 'skipped_services' => 1, 'images' => 2, 'volumes' => 1, 'build_cache' => false, 'expired' => true, 'prune' => false,
            'added' => 0, 'filtered' => false, 'deleted' => false, 'proxied' => false, 'key' => false, 'signed_out' => false, 'undo' => true,
            'change' => 'new', 'tags' => '', 'mode2' => null,
        ]),
        ['trigger' => 'hook', 'via' => 'scim', 'reason' => 'deleted', 'signed_out' => true, 'mode' => 'manual', 'replicas' => 1, 'client' => 'Okta',
            'role' => 'viewer', 'logs' => 4, 'to' => 'partial', 'push_only_newest' => true, 'password_changed' => true, 'deploy_on_push' => null],
        ['trigger' => 'hook:github', 'via' => 'sso_sync', 'mode' => 'auto', 'min' => 2, 'max' => 5, 'cpu_target' => 60, 'nodes' => ['web-2'],
            'metrics' => 7, 'to' => 'hash', 'push_only_newest' => false, 'snapshot_before' => true, 'memory_mb' => 256, 'reason' => 'late',
            'commit' => '', 'trigger2' => 'x'],
        ['trigger' => 'monitor.down', 'services' => 3, 'snapshot_before' => false, 'reason' => 'upload', 'deploy_on_push' => false,
            'type' => 'project', 'count' => 2, 'channel' => 'discord', 'via' => 'mcp', 'schedule' => 'weekly', 'cpus' => 2, 'kind' => 'stuck_deploy'],
        ['trigger' => 'schedule', 'logs' => 1, 'metrics' => 2, 'reason' => 'left', 'channel' => 'teams', 'type' => 'oidc', 'ok' => true],
        ['trigger' => 'webhook', 'seconds' => 7200, 'minutes' => 1500, 'reason' => 'expired', 'expired' => true, 'days' => 3],
        ['trigger' => 'manual', 'seconds' => 200000, 'subjectless' => true],
    ];

    $cases = [];
    foreach ($actions as $action) {
        foreach ($variants as $v => $meta) {
            foreach ([true, false] as $person) {
                foreach ([true, false] as $withSubject) {
                    $a = new Activity;
                    $a->forceFill([
                        'action' => $action,
                        'subject' => $withSubject ? 'shop' : null,
                        'meta' => $meta === [] ? null : $meta,
                        'user_id' => $person ? 1 : null,
                    ]);
                    // Meta PHP itself can't describe (a TypeError) is left out: the panel never writes it.
                    try {
                        $details = ActivityLine::describe($a, true);
                        $plain = ActivityLine::describe($a, false);
                    } catch (\Throwable) {
                        continue;
                    }
                    $cases[] = [
                        'action' => $action, 'variant' => $v, 'person' => $person, 'subject' => $withSubject,
                        'details' => $details, 'plain' => $plain === $details ? null : $plain,
                    ];
                }
            }
        }
    }

    $compact = [];
    foreach ([0, 7, 999, 1000, 12345, 999999, 1000000, 1500000, 1049999, 2000000000, 1250000000, 999999999] as $n) {
        $compact[(string) $n] = ActivityLine::compact($n);
    }

    $palettes = [
        [['background' => '#ffffff', 'text' => '#111111', 'accent' => '#2563eb'], null, 'Inter', 'https://fonts.googleapis.com/css2?family=Inter', ''],
        [null, ['background' => '#0b0b0d', 'text' => '#eeeeec', 'accent' => '#fbbf24', 'panel' => '#000', 'muted' => '#999'], null, null, '.x { color: red; }'],
        [['background' => '#fdf6e3', 'text' => '#073642', 'accent' => '#ccc', 'green' => '#859900', 'border' => '#eee8d5'], ['background' => '#002b36', 'text' => '#fdf6e3', 'accent' => '#268bd2', 'accent_text' => '#fff', 'surface' => '#073642'], "O'Brien \"Sans\";", null, '  '],
    ];
    $themes = array_map(fn ($p) => ['args' => $p, 'css' => ThemeBuilder::build(...$p)], $palettes);

    @mkdir(base_path('next/tests/fixtures/platform'), 0777, true);
    file_put_contents(base_path('next/tests/fixtures/platform/activity_lines.json'), json_encode(
        ['variants' => $variants, 'cases' => $cases, 'compact' => $compact, 'themes' => $themes],
        JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION,
    )."\n");

    expect($cases)->not->toBeEmpty();
});
