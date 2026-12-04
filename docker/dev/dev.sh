#!/usr/bin/env bash
# Run the ServerOS panel in Docker on Linux. See docker/dev/README.md.
#
#   docker/dev/dev.sh setup        first time: .env, dependencies, database
#   docker/dev/dev.sh up           start the panel and the worker
#   docker/dev/dev.sh down         stop them
#   docker/dev/dev.sh logs [svc]   follow the logs
#   docker/dev/dev.sh shell        a shell in the container
#   docker/dev/dev.sh artisan ...  the panel's console (npm run artisan -- ...)
#   docker/dev/dev.sh npm ... / test ... / check
set -euo pipefail

cd "$(dirname "$0")"
root=$(cd ../.. && pwd)

export UID GID
GID=$(id -g)
compose=(docker compose -f compose.yaml)

# A one-off command in the dev image, in the project.
run() {
    "${compose[@]}" run --rm --no-deps panel "$@"
}

# Set KEY=value in .env, replacing the line (commented out or not) if there is one.
env_set() {
    local key=$1 value=$2 file="$root/.env"
    if grep -qE "^#? ?${key}=" "$file"; then
        sed -i -E "s|^#? ?${key}=.*|${key}=${value}|" "$file"
    else
        printf '%s=%s\n' "$key" "$value" >> "$file"
    fi
}

setup() {
    "${compose[@]}" build

    if [ ! -f "$root/.env" ]; then
        cp "$root/.env.example" "$root/.env"
        echo "Created .env from .env.example"
    fi
    # Browsers send *.localhost to 127.0.0.1 by themselves, so the cloud.
    # dashboard host works without touching /etc/hosts.
    env_set APP_URL http://serveros.localhost:3000
    env_set APP_DOMAIN serveros.localhost
    env_set SESSION_DOMAIN .serveros.localhost

    run npm install
    grep -qE '^APP_KEY=.+' "$root/.env" || run npm run artisan -- key:generate
    [ -f "$root/database/database.sqlite" ] || touch "$root/database/database.sqlite"
    run npm run artisan -- migrate --force
    run npm run artisan -- storage:link --force

    echo
    echo "Set up. Start it with: docker/dev/dev.sh up"
}

case "${1:-}" in
    setup) setup ;;
    up)
        "${compose[@]}" up -d
        echo "Panel: http://serveros.localhost:3000  (logs: docker/dev/dev.sh logs)"
        ;;
    down) "${compose[@]}" down ;;
    restart) "${compose[@]}" restart ;;
    logs) shift; "${compose[@]}" logs -f "$@" ;;
    ps) "${compose[@]}" ps ;;
    build) "${compose[@]}" build --pull ;;
    shell) run bash ;;
    artisan) shift; run npm run --silent artisan -- "$@" ;;
    npm) shift; run npm "$@" ;;
    test) shift; run npm test -- "$@" ;;
    check) run sh -c 'npm run typecheck && npm run lint && npm test' ;;
    *)
        sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'
        exit 1
        ;;
esac
