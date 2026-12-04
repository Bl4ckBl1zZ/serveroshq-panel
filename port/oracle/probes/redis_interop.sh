#!/usr/bin/env bash
# Laravel and the Next port on one Redis: each writes cache values, a lock and a queued job the
# way it always does, then reads the other's. Needs a throwaway Redis on a docker network:
#
#   docker network create pfin-net
#   docker run -d --name pfin-redis --network pfin-net -p 127.0.0.1:55401:6379 redis:7-alpine --requirepass pfin-secret
#   port/oracle/probes/redis_interop.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
common="-e REDIS_CLIENT=phpredis -e REDIS_PASSWORD=pfin-secret -e REDIS_PREFIX=pfin-database- -e CACHE_PREFIX=pfin-cache- -e CACHE_STORE=redis -e QUEUE_CONNECTION=redis -e APP_ENV=local"
run_php() { ORACLE_NETWORK=pfin-net ORACLE_ENV="$common -e REDIS_HOST=pfin-redis -e REDIS_PORT=6379" "$repo/port/oracle/run.sh" php port/oracle/probes/redis_interop.php "$1"; }
run_node() { (cd "$repo/next" && REDIS_CLIENT=phpredis REDIS_HOST=127.0.0.1 REDIS_PORT=55401 REDIS_PASSWORD=pfin-secret REDIS_PREFIX=pfin-database- CACHE_PREFIX=pfin-cache- CACHE_STORE=redis QUEUE_CONNECTION=redis node --import tsx scripts/redis-interop.ts "$1"); }

docker exec pfin-redis redis-cli -a pfin-secret --no-auth-warning FLUSHALL >/dev/null
echo "php write:  $(run_php write)"
echo "node write: $(run_node write)"
echo "node read:  $(run_node read)"
echo "php read:   $(run_php read)"
