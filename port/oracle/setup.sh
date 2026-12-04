#!/usr/bin/env bash
# One-time setup of the PHP oracle: the image, then the Laravel tree (port/oracle/tree.sh)
# with vendor/, .env + APP_KEY, node_modules and public/build. run.sh does the same on
# first use; this only does it up front.
set -euo pipefail
cd "$(dirname "$0")/../.."
docker build -t "${ORACLE_IMAGE:-serveros-port-oracle}" port/oracle
port/oracle/run.sh php artisan --version
