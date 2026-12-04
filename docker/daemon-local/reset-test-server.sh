#!/usr/bin/env bash
# Stop and remove only the disposable machine enrolled with daemon-local-token.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
docker stop serveros-daemon-test >/dev/null 2>&1 || true

npx tsx docker/daemon-local/reset-test-server.ts
echo 'Disposable daemon server and its dashboard record removed.'
