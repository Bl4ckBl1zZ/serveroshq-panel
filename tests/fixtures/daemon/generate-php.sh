#!/usr/bin/env bash
# Regenerates the PHP-made daemon CA fixtures. Run from the repo root:
#   port/oracle/run.sh bash next/tests/fixtures/daemon/generate-php.sh
# Writes:
#   php-ca/ca.crt, php-ca/ca.key        `php artisan daemon:ca init` (the PHP command, unmodified)
#   php-ca/gateway/{gateway.crt,gateway.key,ca.crt}   `daemon:ca issue-server --host=gateway.serveros.test`
#   csr-p384.pem, csr-p256.pem, csr-ed25519.pem, csr-rsa.pem   CSRs made by openssl (csr-p384.key: its test key, for the mTLS check)
#   csr-bad-signature.pem               a P-384 CSR whose signature was tampered with
#   php-signed-client.crt               DaemonCertificateAuthority::sign(csr-p384.pem) with the PHP CA
#   php-signed-client.serial            the serial PHP stores in machines.certificate_serial
set -euo pipefail
dir=next/tests/fixtures/daemon
rm -rf "$dir/php-ca" && mkdir -p "$dir/php-ca"
export APP_KEY=base64:xemUQEJt2rk3fJUE9BbIKLYxaOwqNX9LZVc3oLWKWO0= APP_ENV=testing DB_CONNECTION=sqlite DB_DATABASE=:memory: CACHE_STORE=array SESSION_DRIVER=array
export DAEMON_CA_CERT="$PWD/$dir/php-ca/ca.crt" DAEMON_CA_KEY="$PWD/$dir/php-ca/ca.key"
php artisan daemon:ca init
php artisan daemon:ca issue-server --host=gateway.serveros.test --out="$PWD/$dir/php-ca/gateway"

openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:secp384r1 -nodes -keyout "$dir/csr-p384.key" -subj /CN=pending -out "$dir/csr-p384.pem" 2>/dev/null
openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout /tmp/p256.key -subj /CN=pending -out "$dir/csr-p256.pem" 2>/dev/null
openssl req -new -newkey ed25519 -nodes -keyout /tmp/ed.key -subj /CN=pending -out "$dir/csr-ed25519.pem" 2>/dev/null
openssl req -new -newkey rsa:2048 -nodes -keyout /tmp/rsa.key -subj /CN=pending -out "$dir/csr-rsa.pem" 2>/dev/null
# Flip one byte inside the signature BIT STRING (the last bytes of the DER).
openssl req -in "$dir/csr-p384.pem" -outform DER -out /tmp/csr.der
php -r '$d = file_get_contents("/tmp/csr.der"); $i = strlen($d) - 5; $d[$i] = chr(ord($d[$i]) ^ 0x01); echo "-----BEGIN CERTIFICATE REQUEST-----\n".chunk_split(base64_encode($d), 64, "\n")."-----END CERTIFICATE REQUEST-----\n";' > "$dir/csr-bad-signature.pem"

php -r '
require "vendor/autoload.php";
$app = require "bootstrap/app.php";
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
$signed = app(App\Support\DaemonCertificateAuthority::class)->sign(file_get_contents("'"$dir"'/csr-p384.pem"));
file_put_contents("'"$dir"'/php-signed-client.crt", $signed["certificate"]);
file_put_contents("'"$dir"'/php-signed-client.serial", $signed["serial"]);
'
ls -la "$dir" "$dir/php-ca" "$dir/php-ca/gateway"
