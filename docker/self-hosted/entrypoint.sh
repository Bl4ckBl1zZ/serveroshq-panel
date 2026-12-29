#!/bin/bash
# What each container of the self-hosted panel runs, by its command:
#
#   web        migrations, the daemon CA and the gateway's certificate,
#              then the panel (Next.js) behind Caddy (ports 80 and 443);
#              until the install is set up, it prints the web installer's
#              setup code
#   queue      the queue worker
#   scheduler  the scheduler (monitors, backups, workflows and the rest)
#   gateway    the gateway the daemons connect to (port 8443)
#   gateway-certificate
#              a new certificate for the gateway if its own runs out within
#              30 days; prints "issued" when it made one (serveros-panel
#              nightly then restarts the gateway onto it), "current" if not
#
# Anything else runs as given, e.g. `artisan list`.
set -eu

log() { printf '[serveros] %s\n' "$*" >&2; }

# Storage is a volume: a new one starts empty.
prepare_storage() {
    mkdir -p storage/app/private storage/app/public storage/framework/cache/data \
        storage/framework/sessions storage/framework/views storage/framework/testing storage/logs
}

wait_for_database() {
    tries=0
    until node -e '
        const { Client } = require("pg");
        const c = new Client({ host: process.env.DB_HOST || "db", port: Number(process.env.DB_PORT || 5432), database: process.env.DB_DATABASE || "serveros", user: process.env.DB_USERNAME || "serveros", password: process.env.DB_PASSWORD || "", connectionTimeoutMillis: 3000 });
        c.connect().then(() => c.end()).then(() => process.exit(0), () => process.exit(1));
    ' 2>/dev/null; do
        tries=$((tries + 1))
        if [ "$tries" -ge 60 ]; then
            log "the database didn't answer for 2 minutes; check the db container (docker compose logs db)"
            exit 1
        fi
        sleep 2
    done
}

# Node sizes its heap by the whole server and leaves garbage in it until it's
# nearly full. A limit makes it clean up instead; the panel's live data is a
# fraction of it. NODE_OPTIONS in .env comes last, so it wins.
# Fewer malloc arenas for the same reason: by default there are 8 for every CPU.
heap() {
    export NODE_OPTIONS="--max-old-space-size=$1 --max-semi-space-size=2 ${NODE_OPTIONS:-}"
    export MALLOC_ARENA_MAX="${MALLOC_ARENA_MAX:-2}"
}

# Laravel's config, route and view caches have no counterpart in Node; kept
# so this reads like the steps an install has always run.
optimize() {
    artisan optimize --no-interaction >/dev/null
}

# The CA the panel signs each machine's certificate with, made once and
# kept in storage (back it up: machines can't reconnect without it), and
# the gateway's certificate from it, made again a month before it runs out.
# ISSUED is 1 once it has made a new one.
ISSUED=0
daemon_certificates() {
    if [ ! -f "${DAEMON_CA_CERT:-storage/app/private/daemon-ca.crt}" ]; then
        artisan daemon:ca init --no-interaction
    fi

    # Machines connect to the gateway on its own name when it has one (behind
    # a Cloudflare Tunnel, the panel's name is on Cloudflare).
    host="${SERVEROS_GATEWAY_HOST:-${SERVEROS_DOMAIN:-}}"
    [ -n "$host" ] || return 0
    cert=/gateway/gateway.crt
    # An address needs an IP entry (machines never check one against a DNS entry), a name a DNS one.
    case "$host" in
        *:*) check=-checkip ;;
        *[!0-9.]*) check=-checkhost ;;
        *) check=-checkip ;;
    esac
    if [ -f "$cert" ] \
        && openssl x509 -in "$cert" -noout -checkend $((30 * 86400)) >/dev/null 2>&1 \
        && openssl x509 -in "$cert" -noout "$check" "$host" 2>/dev/null | grep -q ' does match certificate'; then
        return 0
    fi
    log "issuing the gateway's certificate for $host"
    rm -f /gateway/gateway.crt /gateway/gateway.key /gateway/ca.crt
    artisan daemon:ca issue-server --host="$host" --out=/gateway --no-interaction
    chmod 0640 /gateway/gateway.key
    ISSUED=1
}

# local_certs: the gateway gets only Caddy's public root, never its data (every private key is there).
publish_panel_ca() {
    case "${CADDY_GLOBAL_OPTIONS:-}" in *local_certs*) ;; *) return 0 ;; esac
    root="${XDG_DATA_HOME:-/data}/caddy/pki/authorities/local/root.crt"
    (
        tries=0
        until [ -f "$root" ] || [ "$tries" -ge 150 ]; do
            tries=$((tries + 1))
            sleep 2
        done
        [ -f "$root" ] && cp "$root" /gateway/panel-ca.crt.new && mv /gateway/panel-ca.crt.new /gateway/panel-ca.crt
    ) &
}

# Next.js on the loopback address and Caddy in front of it, in one container:
# when either stops, the other is stopped too and the container exits, so
# Docker starts it again.
serve() {
    export GOMEMLIMIT="${GOMEMLIMIT:-48MiB}"
    heap "${SERVEROS_WEB_HEAP_MB:-256}"
    # Longer than the 2 minutes Caddy keeps an idle connection: Node's own 5 seconds
    # let it close one just as Caddy sent a machine's report on it (a 502).
    ./node_modules/.bin/next start --hostname 127.0.0.1 --port "${NEXT_PORT:-3000}" --keepAliveTimeout 130000 &
    next_pid=$!
    caddy run --config /etc/caddy/Caddyfile --adapter caddyfile &
    caddy_pid=$!
    trap 'kill -TERM "$next_pid" "$caddy_pid" 2>/dev/null || true' TERM INT
    status=0
    wait -n "$next_pid" "$caddy_pid" || status=$?
    kill -TERM "$next_pid" "$caddy_pid" 2>/dev/null || true
    wait "$next_pid" "$caddy_pid" 2>/dev/null || true
    exit "$status"
}

role="${1:-web}"
case "$role" in
    web)
        prepare_storage
        wait_for_database
        artisan migrate --force --no-interaction
        daemon_certificates
        artisan storage:link --no-interaction >/dev/null 2>&1 || true
        optimize
        log "ServerOS $(cat VERSION 2>/dev/null || echo dev) is starting on https://${SERVEROS_DOMAIN:-localhost}"
        if [ -n "${ACME_EMAIL:-}" ]; then export ACME_EMAIL_OPTION="email ${ACME_EMAIL}"; fi
        if [ "${SERVEROS_TUNNEL:-}" = cloudflare ]; then
            export SERVEROS_HTTP=serve
            log "behind a Cloudflare Tunnel: plain HTTP serves the panel, and Cloudflare does HTTPS"
        fi
        export NEXT_PORT="${NEXT_PORT:-3000}"
        publish_panel_ca
        (artisan daemon:sync-releases --no-interaction >/dev/null 2>&1 || true) &
        # Not set up yet: the setup code the installer asks for, in the log.
        artisan install:code --banner --no-interaction >&2 || true
        touch storage/framework/panel-started || log "Could not record the panel start time. Continuing startup."
        serve
        ;;
    queue)
        prepare_storage
        wait_for_database
        heap "${SERVEROS_WORKER_HEAP_MB:-128}"
        exec node .server/worker.mjs --only=queue
        ;;
    scheduler)
        prepare_storage
        wait_for_database
        # The scheduler stops when the web installer saves new settings
        # (queue:restart), and Docker starts it again on them.
        heap "${SERVEROS_WORKER_HEAP_MB:-128}"
        exec node .server/worker.mjs --only=scheduler
        ;;
    gateway)
        # An older .env points at Caddy's data, which the gateway no longer mounts.
        case "${GATEWAY_PANEL_CA:-}" in /data/*) GATEWAY_PANEL_CA=/gateway/panel-ca.crt ;; esac
        tries=0
        until [ -f /gateway/gateway.crt ] && [ -f /gateway/gateway.key ] \
            && { [ -z "${GATEWAY_PANEL_CA:-}" ] || [ -f "$GATEWAY_PANEL_CA" ]; }; do
            tries=$((tries + 1))
            if [ "$tries" -ge 90 ]; then
                log "no gateway certificate in /gateway yet; the web container makes it as it starts"
                exit 1
            fi
            sleep 2
        done
        export GATEWAY_CA="${GATEWAY_CA:-/gateway/ca.crt}"
        export GATEWAY_CERT="${GATEWAY_CERT:-/gateway/gateway.crt}"
        export GATEWAY_KEY="${GATEWAY_KEY:-/gateway/gateway.key}"
        export GATEWAY_SECRET="${GATEWAY_SECRET:-${DAEMON_GATEWAY_SECRET:-}}"
        # Only for a panel certificate from Caddy's own CA (local_certs).
        [ -n "${GATEWAY_PANEL_CA:-}" ] || unset GATEWAY_PANEL_CA
        exec serveros-gateway
        ;;
    gateway-certificate)
        # Logs go to stderr, so the answer is the only thing on stdout.
        daemon_certificates >&2
        if [ "$ISSUED" = 1 ]; then echo issued; else echo current; fi
        ;;
    *)
        exec "$@"
        ;;
esac
