#!/usr/bin/env bash
# Regenerate the parity manifest in port/manifest/ from the PHP oracle.
#   port/scripts/generate.sh            # everything except schemas
#   port/scripts/generate.sh --schema   # also schema.sql (SQLite) and schema.pgsql.sql (throwaway postgres:17)
# Needs: docker, python3, jq on the host. The oracle image builds itself on first use.
# Test results (test_results.json) come from the last junit run, if any:
#   port/oracle/run.sh php artisan test --compact --log-junit port/oracle/.cache/runs/junit.xml
set -euo pipefail
cd "$(dirname "$0")/../.."
run=port/oracle/run.sh
man=port/manifest
cache=port/oracle/.cache
mkdir -p "$man" "$cache"
# The PHP app runs from the last Laravel commit (port/oracle/tree.sh); run.sh installs
# vendor/, .env and public/build there on first use. Paths under port/ are the same
# inside the container (/app/port).

# APP_ENV=production so local-only routes (/__dev/login) and dev:* commands
# (registered only when isLocal, AppServiceProvider.php:97) stay out; a local
# run is diffed in below and flagged.
base="-e APP_ENV=production -e DB_CONNECTION=sqlite -e DB_DATABASE=:memory:"

echo "routes"
for ed in cloud self-hosted; do
    ORACLE_ENV="$base -e SERVEROS_EDITION=$ed" $run php artisan route:list --json > "$cache/routes-$ed.json"
    ORACLE_ENV="$base -e SERVEROS_EDITION=$ed" $run php artisan route:list --json -vv > "$cache/routes-$ed-vv.json"
done
ORACLE_ENV="-e APP_ENV=local -e DB_CONNECTION=sqlite -e DB_DATABASE=:memory: -e SERVEROS_EDITION=cloud" $run php artisan route:list --json > "$cache/routes-cloud-local.json"
python3 port/scripts/manifest.py routes

echo "reflection dumps"
for kind in models jobs commands mail mcp_tools events middleware config_env api_v1; do
    ORACLE_ENV="$base -e SERVEROS_EDITION=cloud" $run php port/scripts/dump.php "$kind" "$man/$kind.json"
done
ORACLE_ENV="-e APP_ENV=local -e DB_CONNECTION=sqlite -e DB_DATABASE=:memory: -e SERVEROS_EDITION=cloud" $run php port/scripts/dump.php commands "$cache/commands-local.json"
jq -s '.[0] + [.[1][] | select(.dev_only)]' "$man/commands.json" "$cache/commands-local.json" > "$cache/commands-merged.json" && mv "$cache/commands-merged.json" "$man/commands.json"
for ed in cloud self-hosted; do
    ORACLE_ENV="$base -e SERVEROS_EDITION=$ed" $run php port/scripts/dump.php schedule "$cache/schedule-$ed.json"
done
jq -n --slurpfile c "$cache/schedule-cloud.json" --slurpfile s "$cache/schedule-self-hosted.json" \
    '{note: "Schedule::events() with SERVEROS_EDITION=cloud / self-hosted. install:ping only appears when InstallPing::enabled(). Sources: routes/console.php.", by_edition: {cloud: $c[0], "self-hosted": $s[0]}}' \
    > "$man/schedule.json"

echo "pages, tests"
$run php port/scripts/tests.php > "$cache/tests-declared.json"
ORACLE_ENV="$base" $run vendor/bin/pest --list-tests --colors=never > "$cache/pest-list-tests.txt"
python3 port/scripts/manifest.py pages tests

if [ "${1:-}" = "--schema" ]; then
    echo "schema (sqlite)"
    rm -f "$cache/schema.sqlite"
    touch "$cache/schema.sqlite"
    ORACLE_ENV="-e DB_CONNECTION=sqlite -e DB_DATABASE=/app/$cache/schema.sqlite" $run php artisan migrate --force --no-interaction >/dev/null
    sqlite3 "$cache/schema.sqlite" .schema > "$man/schema.sql"

    echo "schema (postgres)"
    net=port-oracle-net pg=port-oracle-pg
    cleanup() { docker rm -f "$pg" >/dev/null 2>&1 || true; docker network rm "$net" >/dev/null 2>&1 || true; }
    trap cleanup EXIT
    cleanup
    docker network create "$net" >/dev/null
    docker run --rm -d --name "$pg" --network "$net" -e POSTGRES_PASSWORD=x -e POSTGRES_DB=serveros postgres:17 >/dev/null
    until docker exec "$pg" pg_isready -U postgres -d serveros >/dev/null 2>&1; do sleep 1; done
    sleep 2
    ORACLE_NETWORK=$net ORACLE_ENV="-e DB_CONNECTION=pgsql -e DB_HOST=$pg -e DB_PORT=5432 -e DB_DATABASE=serveros -e DB_USERNAME=postgres -e DB_PASSWORD=x -e DB_URL=" \
        $run php artisan migrate --force --no-interaction >/dev/null
    docker exec "$pg" pg_dump -U postgres --schema-only --no-owner --no-privileges serveros > "$man/schema.pgsql.sql"
    cleanup
    trap - EXIT
fi

python3 port/scripts/manifest.py summary
echo "done: $man"
