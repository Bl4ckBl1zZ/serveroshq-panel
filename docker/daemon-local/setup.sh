#!/usr/bin/env bash
# Configure the local panel and certificates after build.sh.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

test -f public/releases/daemon/stable/VERSION || { echo 'Run docker/daemon-local/build.sh first.' >&2; exit 1; }
test -x storage/app/private/gateway/serveros-gateway || { echo 'Local gateway binary is missing.' >&2; exit 1; }

if [ ! -f storage/app/private/daemon-ca.crt ]; then
  npm run --silent artisan -- daemon:ca init
fi
if [ ! -f storage/app/private/gateway/gateway.crt ]; then
  npm run --silent artisan -- daemon:ca issue-server --host=gateway.serveros.test --out=storage/app/private/gateway
fi

node -e '
  const fs = require("node:fs");
  const crypto = require("node:crypto");
  const path = ".env";
  if (!fs.existsSync(path)) throw new Error("Missing .env");
  let body = fs.readFileSync(path, "utf8");
  const secret = /^DAEMON_GATEWAY_SECRET=(.+)$/m.exec(body)?.[1] ?? crypto.randomBytes(32).toString("hex");
  for (const [key, value] of Object.entries({
    DAEMON_GATEWAY_SECRET: secret,
    DAEMON_GATEWAY_HOST: "gateway.serveros.test:8443",
    DAEMON_PANEL_URL: "https://serveros.test",
    DAEMON_INSTALL_URL: "https://serveros.test/install.sh",
    DAEMON_RELEASES_URL: "https://serveros.test/releases/daemon",
    DAEMON_INSTALL_READY: "true",
    DAEMON_COMMANDS_ENABLED: "true",
    DAEMON_GATEWAY_INTERNAL_URL: "http://127.0.0.1:8090",
    DAEMON_LOCAL_NODE_PORT: "8088",
    // The CA the install command pins (Herd), as on a home network.
    DAEMON_PANEL_CA: `"${process.cwd()}/docker/test-node/herd-ca.pem"`,
  })) {
    const line = `${key}=${value}`;
    const pattern = new RegExp(`^${key}=.*$`, "m");
    body = pattern.test(body) ? body.replace(pattern, () => line) : body.trimEnd() + "\n" + line + "\n";
  }
  fs.writeFileSync(path, body);
  const gateway = "storage/app/private/gateway/local.env";
  fs.writeFileSync(gateway, `GATEWAY_LISTEN=0.0.0.0:8443\nGATEWAY_INTERNAL=0.0.0.0:8090\nGATEWAY_CA=/certs/ca.crt\nGATEWAY_CERT=/certs/gateway.crt\nGATEWAY_KEY=/certs/gateway.key\nGATEWAY_PANEL_URL=https://serveros.test\nGATEWAY_PANEL_CA=/tmp/herd-ca.pem\nGATEWAY_SECRET=${secret}\n`);
  fs.chmodSync(gateway, 0o600);
'

npm run --silent artisan -- migrate --force
echo 'Local daemon release and panel are configured. Run docker/daemon-local/start-gateway.sh next.'
