#!/usr/bin/env bash
# Upgrade simulation: a Laravel panel install on PostgreSQL 17 + Redis, upgraded in place to the
# Next.js port. Redoes everything end to end and exits non-zero when a check fails.
#
#   port/scripts/upgrade-sim.sh            # all stages, then removes the containers
#   KEEP=1 port/scripts/upgrade-sim.sh     # leave the containers (and state) for poking around
#   port/scripts/upgrade-sim.sh down       # remove the containers
#   port/scripts/upgrade-sim.sh <stage>... # single stages, in this order: up php-migrate php-seed
#                                          #   php-http snapshot build next-migrate next-up verify;
#                                          #   restore puts the snapshot back (then next-migrate
#                                          #   next-up verify again), next-down stops Next, down
#                                          #   removes the containers
#
# What it does:
#   1. throwaway PostgreSQL 17 and Redis 7 containers (pfin-upg-*, 127.0.0.1 only);
#   2. the PHP oracle migrates and seeds them through the app (seed.php), first under an old
#      APP_KEY, then under a new one with the old key in APP_PREVIOUS_KEYS (a key rotation);
#   3. the PHP app is served on http://localhost:$WEB_PORT and a Node client (php-http.ts)
#      registers a passkey, enables 2FA, takes OAuth tokens and signs links through its routes,
#      and records the Inertia props of every page;
#   4. the PHP app stops; the Next.js production build runs its migrations on the same database
#      (they must find the Laravel schema and skip the baseline) and schedule:clear-cache, then
#      `next start` on the same origin plus the worker (queue + scheduler);
#   5. verify.ts checks sign-in (password, TOTP, recovery code, passkey), API, MCP and OAuth
#      tokens, every page against the PHP props, encrypted values, signed links, invitations,
#      the daemon gateway, the queued Laravel jobs and the scheduler.
#
# State (env files, manifest, logs, snapshots) goes to port/oracle/.cache/upgrade-sim.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
state="${UPGRADE_SIM_DIR:-$repo/port/oracle/.cache/upgrade-sim}"
next="$repo"

NET=pfin-upg-net
PG=pfin-upg-pg
REDIS=pfin-upg-redis
PHPWEB=pfin-upg-php
PG_PORT="${PG_PORT:-55420}"
REDIS_PORT="${REDIS_PORT:-55421}"
WEB_PORT="${WEB_PORT:-3520}"
FAKE_PORT="${FAKE_PORT:-3521}"
REDIS_PASSWORD=pfin-upg-secret

log() { printf '\n== %s\n' "$*"; }
die() { printf 'upgrade-sim: %s\n' "$*" >&2; exit 1; }

mkdir -p "$state"

keys() {
    # Two app keys: the "old" one data was first encrypted with, and the current one.
    if [ ! -f "$state/keys.env" ]; then
        {
            echo "OLD_KEY=base64:$(head -c 32 /dev/urandom | base64)"
            echo "NEW_KEY=base64:$(head -c 32 /dev/urandom | base64)"
            echo "GATEWAY_SECRET=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
        } > "$state/keys.env"
    fi
    # shellcheck disable=SC1091
    . "$state/keys.env"
}

# The shared settings of both apps. PHP reaches the containers by name on the docker network,
# Node through the published ports.
common_env() {
    cat <<EOF
APP_NAME=ServerOS
APP_ENV=production
APP_DEBUG=false
APP_URL=http://localhost:$WEB_PORT
APP_DOMAIN=localhost
SERVEROS_EDITION=self-hosted
SERVEROS_TELEMETRY=false
SERVEROS_SUPPORT_ASK=false
SERVEROS_UPDATE_FEED_URL=http://127.0.0.1:9/none
BCRYPT_ROUNDS=12
LOG_CHANNEL=stderr
LOG_LEVEL=warning
DB_CONNECTION=pgsql
DB_DATABASE=serveros
DB_USERNAME=serveros
DB_PASSWORD=serveros
SESSION_DRIVER=database
SESSION_LIFETIME=120
CACHE_STORE=redis
QUEUE_CONNECTION=redis
REDIS_PASSWORD=$REDIS_PASSWORD
MAIL_MAILER=log
MAIL_FROM_ADDRESS=panel@example.com
DAEMON_GATEWAY_SECRET=$GATEWAY_SECRET
DAEMON_GATEWAY_HOST=gateway.localhost
DAEMON_GATEWAY_INTERNAL_URL=http://127.0.0.1:$FAKE_PORT/gateway
DAEMON_COMMANDS_ENABLED=true
GROQ_API_KEY=
MONITORS_ALLOW_PRIVATE=true
DAEMON_INSTALL_READY=true
FAKE_PORT=$FAKE_PORT
SENTRY_LARAVEL_DSN=
VITE_SENTRY_DSN=
EOF
}

write_env() {
    keys
    # PHP, before the key rotation.
    { common_env; cat <<EOF
APP_KEY=$OLD_KEY
DB_HOST=$PG
DB_PORT=5432
REDIS_HOST=$REDIS
REDIS_PORT=6379
REDIS_CLIENT=phpredis
LARAVEL_STORAGE_PATH=/sim/storage
VIEW_COMPILED_PATH=/sim/storage/framework/views
DAEMON_CA_CERT=/sim/storage/app/private/daemon-ca.crt
DAEMON_CA_KEY=/sim/storage/app/private/daemon-ca.key
EOF
    } > "$state/php-old.env"
    # PHP, after it: the new key, the old one in APP_PREVIOUS_KEYS.
    sed -e "s|^APP_KEY=.*|APP_KEY=$NEW_KEY|" "$state/php-old.env" > "$state/php.env"
    echo "APP_PREVIOUS_KEYS=$OLD_KEY" >> "$state/php.env"
    # Next: the same settings, through the published ports and the same storage directory.
    { common_env; cat <<EOF
APP_KEY=$NEW_KEY
APP_PREVIOUS_KEYS=$OLD_KEY
DB_HOST=127.0.0.1
DB_PORT=$PG_PORT
REDIS_HOST=127.0.0.1
REDIS_PORT=$REDIS_PORT
REDIS_CLIENT=phpredis
LARAVEL_STORAGE_PATH=$state/storage
DAEMON_CA_CERT=$state/storage/app/private/daemon-ca.crt
DAEMON_CA_KEY=$state/storage/app/private/daemon-ca.key
PORT=$WEB_PORT
EOF
    } > "$state/next.env"
}

php_run() { # php_run <env file> <cmd...>
    local envfile="$1"; shift
    ORACLE_NETWORK=$NET ORACLE_ENV="--env-file $envfile -v $state:/sim ${PHP_DOCKER_ARGS:-}" "$repo/port/oracle/run.sh" "$@"
}

stage_down() {
    log "removing containers"
    docker rm -fv "$PHPWEB" "$PG" "$REDIS" >/dev/null 2>&1 || true
    docker network rm "$NET" >/dev/null 2>&1 || true
}

port_free() { ! (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null && ! (exec 3<>"/dev/tcp/::1/$1") 2>/dev/null; }

stage_up() {
    stage_next_down
    stage_down
    for p in "$WEB_PORT" "$FAKE_PORT" "$PG_PORT" "$REDIS_PORT"; do port_free "$p" || die "port $p is in use"; done
    rm -rf "$state/storage" "$state/manifest.json" "$state/props" "$state/snapshot"
    rm -f "$state/keys.env"
    write_env
    mkdir -p "$state/storage/app/private" "$state/storage/app/public" "$state/storage/framework/cache/data" \
        "$state/storage/framework/sessions" "$state/storage/framework/views" "$state/storage/logs"
    log "starting PostgreSQL 17 and Redis 7"
    docker network create "$NET" >/dev/null
    docker run -d --name "$PG" --network "$NET" -p "127.0.0.1:$PG_PORT:5432" \
        -e POSTGRES_DB=serveros -e POSTGRES_USER=serveros -e POSTGRES_PASSWORD=serveros postgres:17-alpine >/dev/null
    docker run -d --name "$REDIS" --network "$NET" -p "127.0.0.1:$REDIS_PORT:6379" \
        redis:7-alpine redis-server --requirepass "$REDIS_PASSWORD" --save '' >/dev/null
    # Over TCP: the image's first-start init runs a server on the Unix socket only, then restarts.
    for _ in $(seq 1 90); do
        docker exec "$PG" pg_isready -h 127.0.0.1 -U serveros -d serveros >/dev/null 2>&1 && break
        sleep 1
    done
    docker exec "$PG" pg_isready -h 127.0.0.1 -U serveros -d serveros >/dev/null || die "postgres did not start"
}

stage_php_migrate() {
    write_env
    log "PHP: migrate (old key)"
    php_run "$state/php-old.env" php artisan migrate --force --no-interaction
    php_run "$state/php-old.env" php artisan daemon:ca init --no-interaction
}

stage_php_seed() {
    write_env
    log "PHP: seed data under the old key"
    php_run "$state/php-old.env" php port/scripts/upgrade-sim/seed.php old /sim/manifest.json
    log "PHP: seed data under the new key (old key in APP_PREVIOUS_KEYS)"
    php_run "$state/php.env" php port/scripts/upgrade-sim/seed.php new /sim/manifest.json
}

in_next() { # in_next <cmd...>: run at the repo root with the Next settings exported
    ( set -a; . "$state/next.env"; set +a; cd "$next" && "$@" )
}

wait_for() { # wait_for <url> <seconds>
    for _ in $(seq 1 "$2"); do
        curl -fsS -o /dev/null "$1" 2>/dev/null && return 0
        sleep 1
    done
    return 1
}

stage_php_http() {
    write_env
    log "PHP: serve on http://localhost:$WEB_PORT"
    docker rm -f "$PHPWEB" >/dev/null 2>&1 || true
    PHP_DOCKER_ARGS="-d --name $PHPWEB -p 127.0.0.1:$WEB_PORT:8000 -e PHP_CLI_SERVER_WORKERS=8" \
        php_run "$state/php.env" sh -c 'cd public && exec php -S 0.0.0.0:8000 ../vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php' >/dev/null
    wait_for "http://localhost:$WEB_PORT/up" 60 || { docker logs "$PHPWEB" | tail -20; die "the PHP app did not come up"; }
    log "PHP: users, passkey, 2FA, OAuth, daemon enrolment and page props over HTTP"
    local rc=0
    in_next node --max-http-header-size=1048576 --import tsx e2e/upgrade/php-http.ts "http://localhost:$WEB_PORT" "$state/manifest.json" "$state/props" || rc=$?
    docker logs "$PHPWEB" > "$state/php-web.log" 2>&1 || true
    docker rm -f "$PHPWEB" >/dev/null
    [ "$rc" = 0 ] || die "the PHP-side steps failed (log: $state/php-web.log)"
    log "PHP: one scheduler run, then work left in the queue"
    php_run "$state/php.env" php artisan schedule:run --no-interaction > "$state/php-schedule.log" 2>&1 || true
    php_run "$state/php.env" php port/scripts/upgrade-sim/seed.php jobs /sim/manifest.json
}

stage_snapshot() {
    log "snapshot of the PHP install (PostgreSQL dump, Redis keys)"
    mkdir -p "$state/snapshot"
    docker exec "$PG" pg_dump -U serveros -d serveros -Fc > "$state/snapshot/db.dump"
    in_next node --import tsx e2e/upgrade/redis-snapshot.ts save "$state/snapshot/redis.json"
    rm -rf "$state/snapshot/storage" && cp -a "$state/storage" "$state/snapshot/storage"
    cp "$state/manifest.json" "$state/snapshot/manifest.json"
}

stage_restore() {
    log "restore the PHP install from the snapshot"
    [ -f "$state/snapshot/db.dump" ] || die "no snapshot: run the php stages first"
    stage_next_down
    docker exec "$PG" psql -U serveros -d postgres -qc 'drop database if exists serveros with (force)' -c 'create database serveros owner serveros'
    docker exec -i "$PG" pg_restore -U serveros -d serveros --no-owner < "$state/snapshot/db.dump"
    in_next node --import tsx e2e/upgrade/redis-snapshot.ts restore "$state/snapshot/redis.json"
    rm -rf "$state/storage" && cp -a "$state/snapshot/storage" "$state/storage"
    cp "$state/snapshot/manifest.json" "$state/manifest.json"
    # The custom domain's DNS can't resolve here: domains:check (every minute, on both apps)
    # turns it pending ten minutes after its last check. Count the snapshot as just checked.
    docker exec "$PG" psql -U serveros -d serveros -qc "update workspace_domains set checked_at = now() at time zone 'utc'"
}

stage_build() {
    log "Next: production build"
    in_next npm run build > "$state/next-build.log" 2>&1 || { tail -40 "$state/next-build.log"; die "next build failed"; }
}

stage_next_migrate() {
    write_env
    log "Next: migrate (must find the Laravel schema and skip the baseline)"
    local before after out
    before=$(docker exec "$PG" psql -U serveros -d serveros -tAc 'select count(*) from migrations')
    out=$(in_next npm run --silent migrate 2>&1) || { echo "$out"; die "next migrate failed"; }
    echo "$out"
    grep -q 'Found an existing Laravel schema' <<<"$out" || die "migrate did not detect the Laravel schema"
    after=$(docker exec "$PG" psql -U serveros -d serveros -tAc 'select count(*) from migrations')
    [ "$before" = "$after" ] || die "Laravel's migrations table changed ($before -> $after rows)"
    out=$(in_next npm run --silent migrate 2>&1)
    grep -q 'Nothing to migrate' <<<"$out" || die "a second migrate was not a no-op: $out"
    echo "second run: nothing to migrate; Laravel's migrations table untouched ($after rows)"
    log "Next: clear the overlap locks the PHP scheduler left"
    in_next npm run --silent artisan -- schedule:clear-cache
}

start_bg() { # start_bg <name> <cmd...>: at the repo root, with the Next settings, in its own session
    local name="$1"; shift
    ( set -a; . "$state/next.env"; set +a; cd "$next"; exec setsid "$@" ) > "$state/$name.log" 2>&1 < /dev/null &
    echo $! > "$state/$name.pid"
}

stop_bg() { # stop_bg <name>: the whole process group
    local pid
    pid=$(cat "$state/$1.pid" 2>/dev/null || true)
    [ -n "$pid" ] || return 0
    kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
    kill -KILL -- "-$pid" 2>/dev/null || true
    rm -f "$state/$1.pid"
}

stage_next_down() {
    stop_bg worker
    stop_bg next
    stop_bg fake
}

stage_next_up() {
    write_env
    stage_next_down
    log "Next: fake provider, next start on http://localhost:$WEB_PORT, worker"
    start_bg fake node --import tsx e2e/upgrade/fake-provider.ts "$FAKE_PORT"
    start_bg next ./node_modules/.bin/next start -p "$WEB_PORT" -H 127.0.0.1
    wait_for "http://localhost:$WEB_PORT/up" 90 || { tail -30 "$state/next.log"; die "next start did not come up"; }
    start_bg worker node --import tsx worker/index.ts
    for _ in $(seq 1 30); do grep -q 'Worker started' "$state/worker.log" && break; sleep 1; done
    grep -q 'Worker started' "$state/worker.log" || { cat "$state/worker.log"; die "the worker did not start"; }
}

stage_verify() {
    write_env
    log "verify the upgraded install"
    in_next node --max-http-header-size=1048576 --import tsx e2e/upgrade/verify.ts "http://localhost:$WEB_PORT" "$state"
}

case "${1:-all}" in
    all) ;;
    *) for s in "$@"; do "stage_${s//-/_}"; done; exit 0 ;;
esac

# The full run.
cleanup() {
    stage_next_down
    if [ -z "${KEEP:-}" ]; then stage_down; else echo "KEEP set: containers left running (port/scripts/upgrade-sim.sh down removes them)"; fi
}
trap cleanup EXIT
stage_up
stage_php_migrate
stage_php_seed
stage_php_http
stage_snapshot
stage_build
stage_next_migrate
stage_next_up
stage_verify
log "upgrade simulation passed"
