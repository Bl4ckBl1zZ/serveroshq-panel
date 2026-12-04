# PHP oracle for the Next.js port: runs the existing Laravel app's
# artisan/Pest/composer commands without PHP on the host.
# Extensions: what the lock's packages require (dom, mbstring, openssl,
# fileinfo, iconv, curl, ...: all in php:8.4-cli) plus what CI and the
# self-hosted image install (bcmath, intl, pdo_pgsql, pdo_sqlite, zip, gd,
# exif, pcntl, sockets, redis) and gmp/sodium for webauthn/phpseclib.
# Binaries the app shells out to: ssh-keygen (backup receiver keys,
# app/Support/Backups/ReceiverKey.php) and git http-backend (Api/GitSourceController).
FROM php:8.4-cli-bookworm

COPY --from=mlocati/php-extension-installer:2 /usr/bin/install-php-extensions /usr/local/bin/
RUN install-php-extensions bcmath exif gd gmp intl pcntl pdo_mysql pdo_pgsql pdo_sqlite sockets sodium zip redis \
    && apt-get update \
    && apt-get install -y --no-install-recommends git openssh-client unzip sqlite3 postgresql-client ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=composer:2 /usr/bin/composer /usr/local/bin/composer
# Node builds public/build (the Vite manifest the Inertia pages need in tests,
# as CI does); the Wayfinder Vite plugin calls php artisan during the build.
COPY --from=node:22-bookworm-slim /usr/local/bin/node /usr/local/bin/node
COPY --from=node:22-bookworm-slim /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx

RUN printf 'memory_limit=2G\n' > /usr/local/etc/php/conf.d/oracle.ini
ENV COMPOSER_ALLOW_SUPERUSER=1 COMPOSER_NO_INTERACTION=1 COMPOSER_HOME=/composer
WORKDIR /app

COPY entrypoint.sh /usr/local/bin/oracle-entrypoint
RUN chmod 666 /etc/passwd
ENTRYPOINT ["/usr/local/bin/oracle-entrypoint"]
CMD ["php", "-v"]
