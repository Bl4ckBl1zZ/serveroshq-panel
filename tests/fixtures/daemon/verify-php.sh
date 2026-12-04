#!/usr/bin/env bash
# Checks with PHP 8.4 + OpenSSL that the TypeScript daemon CA interoperates with the PHP one.
# Run from the repo root after generate-php.sh and generate-ts.ts:
#   port/oracle/run.sh bash next/tests/fixtures/daemon/verify-php.sh > tests/fixtures/daemon/oracle-verification.txt
#   (inside the oracle this repo is /app/next, so the next/... paths below are this repo)
# Every line starts with OK or FAIL; the script exits non-zero on any FAIL.
set -uo pipefail
cd next/tests/fixtures/daemon
fail=0
check() { if "$@" >/tmp/out 2>&1; then echo "OK   $*"; else echo "FAIL $*"; sed 's/^/     /' /tmp/out; fail=1; fi; }
normalize() { openssl x509 -in "$1" -noout -text | grep -v -E '^ +([0-9a-f]{2}:)+[0-9a-f]{0,2}$' | sed -E -e '/Serial Number/,+1d' -e 's/(Not (Before|After) *:).*/\1 <date>/'; }

echo "== openssl verify: certificates the port signed, against the CA that signed them"
echo "   (no -x509_strict: PHP's own certificates carry no key identifiers either, see the parity check below)"
for c in ts-signed-by-php-ca.crt ts-signed-p256.crt ts-signed-ed25519.crt ts-signed-rsa.crt ts-signed-serial-ff.crt ts-signed-serial-0a.crt; do
    check openssl verify -purpose sslclient -CAfile php-ca/ca.crt "$c"
done
check openssl verify -purpose sslclient -CAfile ts-ca/ca.crt ts-signed-by-ts-ca.crt
check openssl verify -purpose sslserver -verify_hostname gateway.serveros.test -CAfile ts-ca/ca.crt ts-ca/gateway/gateway.crt
check openssl verify -CAfile ts-ca/ca.crt ts-ca/ca.crt
check openssl verify -purpose sslclient -CAfile php-ca/ca.crt php-signed-client.crt
check sh -c 'openssl verify -x509_strict -CAfile php-ca/ca.crt php-signed-client.crt 2>&1 | grep -q "Missing Authority Key Identifier"'

echo "== openssl x509 -text of the port's certificates equals PHP's (serials, dates, keys and signatures masked)"
check diff <(normalize php-signed-client.crt) <(normalize ts-signed-by-php-ca.crt)
check diff <(normalize php-ca/ca.crt) <(normalize ts-ca/ca.crt)
check diff <(normalize php-ca/gateway/gateway.crt) <(normalize ts-ca/gateway/gateway.crt)

echo "== PHP reads the port's files and serials"
cat > /tmp/check.php <<'PHP'
<?php
$ok = true;
function out(bool $pass, string $what): void { global $ok; echo ($pass ? 'OK   ' : 'FAIL ').$what."\n"; $ok = $ok && $pass; }
$php = openssl_x509_parse(file_get_contents('php-signed-client.crt'));
foreach (['ts-signed-by-php-ca', 'ts-signed-by-ts-ca'] as $name) {
    $x = openssl_x509_parse(file_get_contents("$name.crt"));
    out(strtolower(ltrim($x['serialNumberHex'], '0')) === trim(file_get_contents("$name.serial")), "$name: openssl_x509_parse serialNumberHex matches the stored serial");
    out($x['extensions'] === $php['extensions'], "$name: extensions equal PHP's: ".json_encode($x['extensions']));
    out($x['validTo_time_t'] - $x['validFrom_time_t'] === 365 * 86400, "$name: valid 365 days");
    out($x['subject'] === ['CN' => 'pending'], "$name: subject is the CSR's");
}
out(openssl_x509_parse(file_get_contents('ts-signed-serial-ff.crt'))['serialNumberHex'] === str_repeat('FF', 16), 'serial ff..ff reads back as FF..FF (00 pad kept it positive)');
out(openssl_x509_parse(file_get_contents('ts-signed-serial-0a.crt'))['serialNumberHex'] === '0A'.str_repeat('11', 14), 'serial 000a11.. reads back as 0A11.. (leading zero byte dropped)');
$ca = openssl_x509_parse(file_get_contents('ts-ca/ca.crt'));
out($ca['subject'] === openssl_x509_parse(file_get_contents('php-ca/ca.crt'))['subject'], 'TS CA subject equals the PHP CA subject: '.json_encode($ca['subject']));
$phpCa = openssl_x509_parse(file_get_contents('php-ca/ca.crt'));
out($ca['serialNumberHex'] === $phpCa['serialNumberHex'] && $ca['serialNumber'] === '0' && $ca['validTo_time_t'] - $ca['validFrom_time_t'] === 3650 * 86400, "TS CA: serial 0 (serialNumberHex {$ca['serialNumberHex']} like PHP's {$phpCa['serialNumberHex']}), 3650 days");
out($ca['extensions'] === $phpCa['extensions'], 'TS CA extensions equal PHP\'s: '.json_encode($ca['extensions']));
$gw = openssl_x509_parse(file_get_contents('ts-ca/gateway/gateway.crt'));
$phpGw = openssl_x509_parse(file_get_contents('php-ca/gateway/gateway.crt'));
out($gw['extensions'] === $phpGw['extensions'] && $gw['subject'] === $phpGw['subject'], 'TS gateway certificate extensions and subject equal PHP\'s: '.json_encode($gw['extensions']));
foreach (['ts-ca/ca' => 'ts-ca/ca', 'ts-ca/gateway/gateway' => 'ts-ca/gateway/gateway'] as $crt => $key) {
    $k = openssl_pkey_get_private(file_get_contents("$key.key"));
    out($k !== false && openssl_pkey_get_details($k)['ec']['curve_name'] === 'secp384r1', "$key.key: openssl_pkey_get_private reads it, secp384r1");
    out($k !== false && openssl_x509_check_private_key(file_get_contents("$crt.crt"), $k), "$crt.crt matches $key.key");
}
out(file_get_contents('ts-ca/gateway/ca.crt') === file_get_contents('ts-ca/ca.crt'), 'issue-server copied ca.crt');
exit($ok ? 0 : 1);
PHP
php /tmp/check.php || fail=1

echo "== PHP's DaemonCertificateAuthority signs with the CA the port created"
cd /app
cat > /tmp/sign.php <<'PHP'
<?php
require 'vendor/autoload.php';
$app = require 'bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
config(['daemon.ca_cert' => 'next/tests/fixtures/daemon/ts-ca/ca.crt', 'daemon.ca_key' => 'next/tests/fixtures/daemon/ts-ca/ca.key']);
$signed = app(App\Support\DaemonCertificateAuthority::class)->sign(file_get_contents('next/tests/fixtures/daemon/csr-p384.pem'));
file_put_contents('/tmp/php-by-ts-ca.crt', $signed['certificate']);
echo "OK   PHP signed csr-p384.pem with ts-ca (serial {$signed['serial']})\n";
PHP
APP_KEY=base64:xemUQEJt2rk3fJUE9BbIKLYxaOwqNX9LZVc3oLWKWO0= APP_ENV=testing DB_CONNECTION=sqlite DB_DATABASE=:memory: CACHE_STORE=array SESSION_DRIVER=array php /tmp/sign.php || fail=1
check openssl verify -purpose sslclient -CAfile next/tests/fixtures/daemon/ts-ca/ca.crt /tmp/php-by-ts-ca.crt
cd next/tests/fixtures/daemon

echo "== mutual TLS: the port's gateway certificate and a client certificate the port signed"
openssl s_server -quiet -accept 18443 -www -cert ts-ca/gateway/gateway.crt -key ts-ca/gateway/gateway.key -CAfile ts-ca/ca.crt -Verify 1 -verify_return_error >/tmp/server.log 2>&1 &
server=$!
sleep 1
check sh -c 'printf "GET / HTTP/1.0\r\n\r\n" | openssl s_client -connect 127.0.0.1:18443 -servername gateway.serveros.test -verify_hostname gateway.serveros.test -CAfile ts-ca/ca.crt -verify_return_error -cert ts-signed-by-ts-ca.crt -key csr-p384.key 2>&1 | grep -q "Verify return code: 0 (ok)"'
kill $server 2>/dev/null
exit $fail
