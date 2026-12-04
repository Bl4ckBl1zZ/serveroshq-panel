#!/usr/bin/env bash
# Run a command in the PHP oracle container. The repo no longer holds the Laravel app:
# /app is the last Laravel commit (port/oracle/tree.sh materialises it from git into
# port/oracle/.cache/laravel/<sha>). This repo is mounted at /app/next (where the port
# lived while both apps shared the tree, so the probes' next/... paths still land here)
# and its port/ at /app/port, so the dump scripts and their output stay in this repo.
#   port/oracle/run.sh php artisan test --compact
#   port/oracle/run.sh php port/scripts/dump.php models port/manifest/models.json
# The first run installs vendor/, writes .env with an APP_KEY and builds public/build
# (the Inertia feature tests need the Vite manifest) inside that tree.
# Env: ORACLE_NETWORK=<docker network> to join one (e.g. for a throwaway postgres),
#      ORACLE_ENV="-e FOO=bar ..." extra docker run args,
#      LARAVEL_COMMIT=<rev> another commit than port/oracle/LARAVEL_COMMIT.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
image="${ORACLE_IMAGE:-serveros-port-oracle}"
tree="$("$here/tree.sh")"

if ! docker image inspect "$image" >/dev/null 2>&1; then
    docker build -t "$image" "$here" >&2
fi
mkdir -p "$here/.cache/composer/npm" "$tree/port" "$tree/next"

oracle() { # oracle [docker args...] -- <cmd...>
    local args=()
    while [ "$1" != "--" ]; do args+=("$1"); shift; done
    shift
    # shellcheck disable=SC2086
    docker run --rm "${args[@]}" \
        --user "$(id -u):$(id -g)" \
        -e HOME=/tmp -e COMPOSER_HOME=/composer -e npm_config_cache=/composer/npm \
        -v "$tree:/app" \
        -v "$repo:/app/next" \
        -v "$repo/port:/app/port" \
        -v "$here/.cache/composer:/composer" \
        -w /app \
        ${ORACLE_ENV:-} \
        "$image" "$@"
}

if [ ! -f "$tree/vendor/autoload.php" ]; then
    ORACLE_ENV= oracle -- composer install --no-progress >&2
fi
if [ ! -f "$tree/.env" ]; then
    cp "$tree/.env.example" "$tree/.env"
    ORACLE_ENV= oracle -- php artisan key:generate --no-interaction >&2
fi
if [ ! -f "$tree/public/build/manifest.json" ]; then
    ORACLE_ENV= oracle -- sh -c 'npm ci --no-audit --no-fund && npm run build' >&2
fi

tty=()
[ -t 0 ] && [ -t 1 ] && tty=(-it)
net=()
[ -n "${ORACLE_NETWORK:-}" ] && net=(--network "$ORACLE_NETWORK")
oracle "${tty[@]}" "${net[@]}" -- "$@"
